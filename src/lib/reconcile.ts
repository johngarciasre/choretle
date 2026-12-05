/**
 * Reconcile today's list against the slate a leader has just edited (P6, §8, D7).
 *
 * Generation converges and never mutates (D2), and the tick never tops up a list
 * that already exists (D21) — otherwise a deleted chore would come back within
 * fifteen minutes. So an edit made at nine in the morning would otherwise reach
 * the board tomorrow, and "eventually" is not a plan. Reconcile is the one place
 * that closes the gap: **synchronously, inside the request that caused it**, and
 * it is the only intended top-up path in the system.
 *
 * What it does, all against the household's current local day:
 *
 *   create    if the slate is due today and has no list, create it exactly as
 *             generation would — by calling `generateForSlateDay`, never by
 *             growing a second planner
 *   converge  insert the jobs the slate's current plan is missing, with the same
 *             `(list_id, slate_task_id, generation_slot)` key generation uses, so
 *             running it twice is free — but never a second copy of a chore that
 *             already has a row today, even one we refused to move
 *   update    a row nobody has touched takes the new owner, points, name and
 *             generation slot, which is what makes a rotation change reach
 *             today's job instead of tomorrow's
 *   remove    a task that has left the slate: an untouched row is deleted with its
 *             `list_task`, a touched one is marked `lost` with reason
 *             `removed_from_slate`
 *
 * What it never touches:
 *
 *   - a `done`, `under_review` or `lost` row (history is not the editor's to move);
 *   - any row a person has touched (see `UNTOUCHED` below);
 *   - a job with no `slate_task_id` — an ad-hoc chore someone added to the list
 *     is not this slate's work;
 *   - a task that is still on the slate but whose own schedule skipped today. A
 *     schedule that excludes today is not a removal, and an edit is no reason to
 *     throw away work that already exists.
 *
 * Two judgement calls, both documented where they live: `UNTOUCHED` (a comment
 * counts as a touch) and the transaction boundary in `reconcileSlateToday`.
 */
import { withTx, getDb } from "@/db";
import {
  countListsBefore,
  getHouseholdTimezone,
  getListBySlateAndExactDate,
  getRotationsBySlate,
  getSlateById,
  resolveSlateTaskSet,
} from "@/lib/db/service";
import { generateForSlateDay, normalizeRotations, planSlateJobs, tasksForDay, type PlannedJob, type PricingFn } from "@/lib/slateAutoGen";
import { loadPricingContext } from "@/lib/points/pricing";
import { resolveLostJob } from "@/lib/jobLoss";
import { shouldGenerateList } from "@/lib/points";
import { calendarDateOf, todayIn } from "@/lib/schedule";
import { error as logError, info as logInfo } from "@/lib/logger.server";

// ─── Types ──────────────────────────────────────────────────────────

/** What reconcile changed in today's list. Returned by the routes, shown in the builder. */
export interface ReconcileSummary {
  /** Jobs the plan wanted and the list did not have. */
  added: number;
  /** Untouched rows rewritten to the plan (a new owner, points or name). */
  updated: number;
  /** Untouched rows deleted because their task left the slate. */
  removed: number;
  /** Touched rows marked `lost` because their task left the slate. */
  lost: number;
}

/** The summary an edit that changed nothing today returns. */
const NOTHING_RECONCILED: ReconcileSummary = { added: 0, updated: 0, removed: 0, lost: 0 };

/** `job_history.details` for work retired because its task left the slate. */
export const REMOVED_FROM_SLATE = "removed_from_slate";

/** Statuses reconcile may retire. `done` is history and `lost` is already final. */
const RETIRABLE_STATUSES: readonly string[] = ["todo", "doing"];

/**
 * "Nobody has touched this job", exactly §8's definition and in exactly one
 * place:
 *
 *   status `todo`, no `job_history`, no comments, no photos.
 *
 * A comment counts as a touch even though it is not a status change: it is a
 * person's words attached to that one chore, and reassigning the row would
 * silently re-attribute the conversation while deleting it would destroy the
 * words. The cost of being wide is small — one job keeps today's assignment and
 * the next occurrence gets the edit — and the cost of being narrow is losing
 * something a person wrote. Photos are the same argument, one step stronger.
 *
 * Written against the table name, not an alias, so the same fragment can be used
 * in the read and re-asserted in the writes below.
 *
 * Only a **pending** review counts. Reviews are real now (ownership-reviews
 * plan), and a row that has been decided is history: a rejected or expired
 * takeover must not freeze its job from reconcile forever.
 *
 * `job_history` is still a touch, with one deliberate exception: a takeover
 * decision that **moved no work** (`takeover_rejected`, `takeover_withdrawn`,
 * `takeover_expired`) must not lock its job either. §16.10 keeps writing those
 * rows, so the only way a rejected/expired takeover can leave the job
 * untouched is for those three actions not to count. `takeover_approved` does
 * count — the work moved. Completion `review_rejected`/`review_withdrawn` count
 * too, because the status moved with them.
 */
const UNTOUCHED = `jobs.status = 'todo'
      AND NOT EXISTS (
        SELECT 1 FROM job_history h
         WHERE h.job_id = jobs.id
           AND h.action NOT IN ('takeover_rejected', 'takeover_withdrawn', 'takeover_expired')
      )
      AND NOT EXISTS (SELECT 1 FROM comments c WHERE c.job_id = jobs.id)
      AND NOT EXISTS (SELECT 1 FROM photos p WHERE p.object_type = 'job' AND p.object_id = jobs.id)
      AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r.job_id = jobs.id AND r.status = 'pending')`;

/** A job already in today's list, as reconcile needs to see it. */
interface ExistingJob {
  id: string;
  /** Null for an ad-hoc job somebody added by hand: never ours to move. */
  slateTaskId: string | null;
  /** The generator stamp. Null only on legacy rows. */
  slot: string | null;
  assignedTo: string | null;
  name: string;
  points: number;
  /** Pricing snapshot; a change in any of these re-prices an untouched `todo` row. */
  pointsBase: number;
  pointsAdjustment: number;
  pointsBonusPct: number;
  status: string;
  /** Anything a person did to this row (see `UNTOUCHED`). */
  touched: boolean;
}

/** An untouched row taking on a plan target: the new slot is part of the change. */
interface PlannedUpdate {
  job: ExistingJob;
  target: PlannedJob;
}

function nothing(added = 0): ReconcileSummary {
  return { ...NOTHING_RECONCILED, added };
}

/** Does an existing untouched row already match the target? */
function matches(job: ExistingJob, target: PlannedJob): boolean {
  return (
    job.slot === target.slot &&
    (job.assignedTo ?? null) === (target.assignedTo ?? null) &&
    job.name === target.name &&
    (job.points ?? 0) === (target.points ?? 0) &&
    (job.pointsBase ?? 0) === (target.pointsBase ?? 0) &&
    (job.pointsAdjustment ?? 0) === (target.pointsAdjustment ?? 0) &&
    (job.pointsBonusPct ?? 0) === (target.pointsBonusPct ?? 0)
  );
}

// ─── Reconcile ──────────────────────────────────────────────────────

/**
 * Bring today's list for `slateId` in line with the slate as it is right now.
 *
 * Call it after the edit has been committed, from the route that made it.
 *
 * **Not in the edit's transaction**, deliberately.
 *
 * The factual position: no route holds a transaction around an edit. Handlers run
 * under `runWithTenant`, and every statement goes through `queryAsTenant`, which
 * opens and commits its own transaction per statement — so there is nothing to
 * nest into and no held row locks to block on. Making the *edit* transactional
 * would be a far larger change than this phase, and `withTx` genuinely cannot
 * nest (PGlite refuses the nested `begin`), while `generateForSlateDay` already
 * owns the transaction that creates the list.
 *
 * So the honest guarantee is: the edit and the reconcile are two commits. What
 * keeps that safe is that reconcile is **idempotent and conditional by
 * construction** — every insert carries the converge key, every update and delete
 * re-asserts `UNTOUCHED`, and nothing pays points. A reconcile that dies half way
 * leaves a list that is still valid but *stale*, which the **next edit**
 * converges. Note what does not: neither the tick nor "Generate now" tops up an
 * existing list (D21), so an edit is the only thing that closes that gap — which
 * is exactly why `reconcileOrNone` reports `null` rather than pretending the day
 * is current. The one thing outside this transaction that does write is
 * `resolveSlateTaskSet` (it materialises `slate_tasks` rows for tag-included
 * tasks), so a failure after that leaves those rows behind; they are harmless and
 * the next call finds them, but it is the stickier half of the partial state.
 *
 * @param now the instant the caller believes it is. Only decides which day "today"
 *   is (through the household's timezone), and it is a parameter so a test can
 *   reconcile a specific day instead of whatever the machine's clock says.
 */
export async function reconcileSlateToday(
  slateId: string,
  householdId: string,
  now: Date = new Date(),
): Promise<ReconcileSummary> {
  const slate = await getSlateById(slateId);
  if (!slate || slate.household_id !== householdId) return nothing();

  const localDate = todayIn(await getHouseholdTimezone(householdId), now);

  // A day the slate does not occur on is not an edit's business: a new schedule
  // or a deactivation must not manufacture today's work. `shouldGenerateList` is
  // generation's own predicate, so the two cannot disagree about "due".
  const due = shouldGenerateList(
    {
      isActive: slate.is_active === 1 || slate.is_active === true,
      createdAt: slate.created_at ?? slate.createdAt,
      frequency: slate.frequency,
      interval: slate.interval,
      schedule: slate.schedule,
    },
    localDate,
  );
  if (!due) return nothing();

  // Step 1: an edit should be visible today. `generateForSlateDay` owns the
  // planner, the list insert, the D14 close of the superseded list and the
  // conflict-key insert, so reconcile calls it rather than copying it. When it
  // created the list, its jobs *are* the plan: there is nothing left to fix.
  const generated = await generateForSlateDay(slateId, householdId, localDate);
  if (generated.created.length > 0) return nothing(generated.created.length);

  // The list already exists (generation never topped one up above) — or it does
  // not, because every task was filtered out for today, and then there is nothing
  // to converge into.
  const list = await getListBySlateAndExactDate(slateId, localDate);
  if (!list) return nothing();

  // The plan, from the same three functions generation uses (§5 step 1). The
  // occurrence counter is derived from lists, exactly as in generation, so a
  // rotation change is a plan change and not a re-count.
  const slateTasks = await resolveSlateTaskSet(slateId);
  const dueTasks = tasksForDay(slateTasks, calendarDateOf(localDate));
  const rotations = normalizeRotations(await getRotationsBySlate(slateId), slateId);
  const pricingContext = await loadPricingContext(
    getDb(),
    householdId,
    dueTasks.map((task: any) => task.slateTaskId),
  );
  const pricing: PricingFn = (slateTaskId, userId) => {
    if (!userId) return { adjustment: 0, boostPct: 0 };
    return {
      adjustment: pricingContext.adjustments.get(`${slateTaskId}:${userId}`) ?? 0,
      boostPct: pricingContext.boostEnabled
        ? pricingContext.boosts.get(userId) ?? 0
        : 0,
    };
  };
  const planned = planSlateJobs(slate, dueTasks, rotations, await countListsBefore(slateId, localDate), pricing);

  const onSlate = new Set<string>(slateTasks.map((task: any) => task.slateTaskId));

  const targetsByTask = new Map<string, PlannedJob[]>();
  for (const target of planned) {
    const bucket = targetsByTask.get(target.slateTaskId);
    if (bucket) bucket.push(target);
    else targetsByTask.set(target.slateTaskId, [target]);
  }

  // Steps 2–4, in one transaction: the list and its jobs are the ledger, so a
  // converge either lands whole or not at all.
  return await withTx(async (db) => {
    // Re-read the list inside the transaction: everything below writes rows that
    // point at it, and there are no foreign keys to catch a vanished list.
    const listRow = (await db
      .prepare(`SELECT start_date FROM lists WHERE id = ?`)
      .get(list.id)) as any;
    if (!listRow) return nothing();

    const dueDate = new Date(listRow.start_date).toISOString();

    const rows = (await db
      .prepare(
        `SELECT jobs.id, jobs.slate_task_id, jobs.generation_slot, jobs.assigned_to,
                jobs.name, jobs.points, jobs.points_base, jobs.points_adjustment,
                jobs.points_bonus_pct, jobs.status,
                (NOT (${UNTOUCHED})) AS touched
           FROM jobs
          WHERE jobs.list_id = ?`,
      )
      .all(list.id)) as any[];

    const byTask = new Map<string, ExistingJob[]>();
    for (const row of rows) {
      const job: ExistingJob = {
        id: row.id,
        slateTaskId: row.slate_task_id ?? null,
        slot: row.generation_slot ?? null,
        assignedTo: row.assigned_to ?? null,
        name: row.name,
        points: row.points ?? 0,
        pointsBase: row.points_base ?? 0,
        pointsAdjustment: row.points_adjustment ?? 0,
        pointsBonusPct: row.points_bonus_pct ?? 0,
        status: row.status,
        touched: Boolean(row.touched),
      };
      if (!job.slateTaskId) continue; // ad-hoc chore: not this slate's work
      const bucket = byTask.get(job.slateTaskId);
      if (bucket) bucket.push(job);
      else byTask.set(job.slateTaskId, [job]);
    }

    const updates: PlannedUpdate[] = [];
    const inserts: PlannedJob[] = [];
    const deletes: string[] = [];
    const losses: string[] = [];
    /** Tasks whose `list_tasks` row may now be orphaned. */
    const orphanCandidates = new Set<string>();

    // Steps 2 + 3, per task the slate still has today.
    for (const [slateTaskId, targets] of targetsByTask) {
      const current = byTask.get(slateTaskId) ?? [];
      const claimed = new Set<string>();
      const unmatched: PlannedJob[] = [];

      // A row already in the target's slot is the same job: keep its id and, if
      // nobody has touched it, bring it up to the plan.
      for (const target of targets) {
        const same = current.find((job) => !claimed.has(job.id) && job.slot === target.slot);
        if (!same) {
          unmatched.push(target);
          continue;
        }
        claimed.add(same.id);
        // Only a row nobody has touched may be rewritten (§8 step 3). A claimed
        // pool job lands here with the same slot and a different owner, and that
        // owner is a person, not a plan.
        if (!same.touched && !matches(same, target)) updates.push({ job: same, target });
      }

      // A target whose slot nobody occupies takes over an untouched row for the
      // same task instead of inserting a second copy of the same chore beside it.
      // This is the rotation change: the row moves to the new owner's slot, which
      // is also what keeps the converge key occupied for the next run.
      const spares = current.filter((job) => !claimed.has(job.id) && !job.touched);
      for (const target of unmatched) {
        const spare = spares.shift();
        if (spare) {
          claimed.add(spare.id);
          updates.push({ job: spare, target });
          continue;
        }
        // The task still has a row in this list that we refused to move because
        // somebody has touched it. Inserting the plan's copy beside it would put
        // the same chore in today's list twice — the duplicate the converge key
        // exists to prevent (D20) — and would hand a second person work the first
        // person is already doing. Today keeps the row; the next occurrence
        // starts from the new plan.
        if (current.some((job) => !claimed.has(job.id))) continue;
        inserts.push(target);
      }

      // Leftovers nobody has touched are work the edit has just stopped asking
      // for (a cast member left `all` mode, a mode change shrank the fan-out).
      // There is nothing to preserve in them. A touched leftover is left exactly
      // as it is: the edit did not ask to retire anybody's work.
      for (const job of current) {
        if (claimed.has(job.id) || job.touched) continue;
        deletes.push(job.id);
        orphanCandidates.add(slateTaskId);
      }
    }

    // Step 4: tasks that have left the slate entirely.
    for (const [slateTaskId, jobs] of byTask) {
      if (targetsByTask.has(slateTaskId)) continue;
      // Still on the slate: its own schedule did not want it today. Not a
      // removal, and not a reason to delete or retire anything.
      if (onSlate.has(slateTaskId)) continue;

      for (const job of jobs) {
        if (!job.touched) {
          deletes.push(job.id);
          orphanCandidates.add(slateTaskId);
          continue;
        }
        // `done`, `under_review` and `lost` are not reachable from here — they
        // are history, and the edit no longer concerns them.
        if (!RETIRABLE_STATUSES.includes(job.status)) continue;
        losses.push(job.id);
        orphanCandidates.add(slateTaskId);
      }
    }

    const nowISO = new Date().toISOString();
    let updated = 0;
    let added = 0;
    let removed = 0;
    let lost = 0;

    for (const change of updates) {
      // `UNTOUCHED` re-asserted on the write: the row was read a moment ago in
      // this same transaction, and this is what keeps a concurrent claim or
      // comment from being overwritten by a plan computed before it.
      const result = await db
        .prepare(
          `UPDATE jobs
              SET assigned_to = ?, name = ?, points = ?,
                  points_base = ?, points_adjustment = ?, points_bonus_pct = ?,
                  generation_slot = ?, updated_at = ?
            WHERE jobs.id = ?
              AND ${UNTOUCHED}
              AND jobs.generation_slot IS NOT DISTINCT FROM ?`,
        )
        .run(
          change.target.assignedTo,
          change.target.name,
          change.target.points,
          change.target.pointsBase,
          change.target.pointsAdjustment,
          change.target.pointsBonusPct,
          change.target.slot,
          nowISO,
          change.job.id,
          change.job.slot,
        );
      updated += result.rowCount;
    }

    for (const target of inserts) {
      // The one intended top-up, with generation's own conflict key (D20): a
      // second reconcile for the same day finds every slot occupied and inserts
      // nothing.
      const inserted = (await db
        .prepare(
          `INSERT INTO jobs (id, list_id, slate_task_id, assigned_to, name, points,
                             points_base, points_adjustment, points_bonus_pct,
                             status, due_date, generation_slot, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'todo', ?, ?, ?, ?)
           ON CONFLICT (list_id, slate_task_id, generation_slot) WHERE slate_task_id IS NOT NULL DO NOTHING
           RETURNING id`,
        )
        .all(
          `job-${crypto.randomUUID()}`,
          list.id,
          target.slateTaskId,
          target.assignedTo,
          target.name,
          target.points,
          target.pointsBase,
          target.pointsAdjustment,
          target.pointsBonusPct,
          dueDate,
          target.slot,
          nowISO,
          nowISO,
        )) as any[];
      if (inserted.length === 0) continue;
      added += 1;

      await db
        .prepare(
          `INSERT INTO list_tasks (id, list_id, slate_task_id, points_override)
           SELECT ?, ?, ?, ? WHERE NOT EXISTS (
             SELECT 1 FROM list_tasks WHERE list_id = ? AND slate_task_id = ?
           )`,
        )
        .run(
          `ltask-${crypto.randomUUID()}`,
          list.id,
          target.slateTaskId,
          target.points,
          list.id,
          target.slateTaskId,
        );
    }

    for (const jobId of deletes) {
      const result = await db
        .prepare(`DELETE FROM jobs WHERE jobs.id = ? AND ${UNTOUCHED}`)
        .run(jobId);
      removed += result.rowCount;
    }

    for (const jobId of losses) {
      // One implementation of "retire as lost", shared with retirement: the
      // token in `details` is what the digest groups on, exactly as its reasons
      // are ("superseded", "slate_inactive", "stale"). `removed_from_slate` is
      // administrative and stays neutral.
      if (await resolveLostJob(db, jobId, REMOVED_FROM_SLATE, nowISO)) lost += 1;
    }

    // §8 asks for the `list_task` to go with a removed job. It is one row per
    // slate task per list however many people the job fanned out to, so it only
    // goes when nothing in the list still points at it.
    for (const slateTaskId of orphanCandidates) {
      await db
        .prepare(
          `DELETE FROM list_tasks
            WHERE list_id = ? AND slate_task_id = ?
              AND NOT EXISTS (
                SELECT 1 FROM jobs WHERE list_id = ? AND slate_task_id = ?
              )`,
        )
        .run(list.id, slateTaskId, list.id, slateTaskId);
    }

    return { added, updated, removed, lost };
  });
}

/**
 * Reconcile, and never let it fail the edit that triggered it.
 *
 * The leader's save is valid whether or not today's list could be converged into;
 * a thrown reconcile would turn that save into a 500 for a reason they did not
 * cause and cannot fix. The failure is logged, the route answers with
 * `reconcile: null`, and every reconcile step is idempotent, so the next edit (or
 * the next manual generate) picks it up.
 *
 * A rotation route reads its slate id from the row it just deleted, so a missing
 * one is a no-op rather than a 500.
 */
export async function reconcileOrNone(
  householdId: string,
  slateId: string | null | undefined,
): Promise<ReconcileSummary | null> {
  if (!slateId) return null;
  try {
    const summary = await reconcileSlateToday(slateId, householdId);
    // A deleted untouched job has no history row by definition, so this line is
    // the only trace of "a chore vanished from the board this morning".
    if (summary.added || summary.updated || summary.removed || summary.lost) {
      logInfo({ slateId, householdId, ...summary }, "[reconcile] today's list changed");
    }
    return summary;
  } catch (err) {
    logError(
      { err: String(err), stack: (err as Error).stack, slateId, householdId },
      "[reconcile] today's list was not reconciled",
    );
    return null;
  }
}
