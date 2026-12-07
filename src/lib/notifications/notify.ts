/**
 * Notifications plan §3 / N1, N4, N7: the single writer of notifications.
 *
 * Like `awardPoints()` for the ledger, producers call only this. It resolves
 * the audience to current membership user ids and materialises one inbox row
 * per recipient.
 *
 * The publisher never throws and never joins a transaction: notifications are
 * like sending email, and an inbox failure must not fail the review, tick or
 * completion that produced it. It issues two plain autocommit statements through
 * `getDb()` — never `withTx` (it cannot nest on PGlite, and atomicity across the
 * two is not required).
 */
import { getDb } from "@/db";
import { currentRequestId } from "@/db/tenant";
import { error as logError, warn as logWarn } from "@/lib/logger.server";
import { getNotificationDefinition } from "./registry";
import type { Audience, PublishInput, PublishResult } from "./types";

interface AudienceQuery {
  sql: string;
  params: string[];
}

/** The subquery that yields recipient user ids, snapshotted at publish time. */
function audienceRecipients(audience: Audience, householdId: string): AudienceQuery {
  switch (audience.kind) {
    case "user":
      return { sql: "select ? as user_id", params: [audience.userId] };
    case "role":
      return {
        sql: "select user_id from memberships where household_id = ? and role = ?",
        params: [householdId, audience.role],
      };
    case "household":
      return {
        sql: "select user_id from memberships where household_id = ?",
        params: [householdId],
      };
    default: {
      const exhaustive: never = audience;
      throw new Error(`publishNotification: unknown audience ${String(exhaustive)}`);
    }
  }
}

/**
 * Publish one fact to an audience (N1, N4, N7).
 *
 * Validation happens first, so an unknown type or malformed payload records
 * nothing. The event insert is idempotent on `(household_id, dedupe_key)`; a
 * duplicate returns `deduped: true` and skips fanout entirely. The fanout is a
 * single `INSERT ... SELECT`, so the event and inbox rows stay consistent
 * enough without a transaction. Zero recipients is a success.
 */
export async function publishNotification(input: PublishInput): Promise<PublishResult> {
  try {
    const definition = getNotificationDefinition(input?.type);
    if (!definition) {
      const message = `publishNotification: unknown notification type "${String(input?.type)}"`;
      logWarn(message);
      return { published: false, deduped: false, recipients: 0, error: message };
    }
    if (!definition.validate(input.payload)) {
      const message = `publishNotification: invalid payload for "${input.type}"`;
      logWarn(message);
      return { published: false, deduped: false, recipients: 0, error: message };
    }

    // Resolve the audience shape before writing anything: an impossible
    // audience is a producer bug, not an event worth recording.
    const recipients = audienceRecipients(input.audience, input.householdId);

    const db = getDb();
    const eventId = `nev-${crypto.randomUUID()}`;
    const payload = JSON.stringify(input.payload ?? {});
    const requestId = input.requestId ?? currentRequestId() ?? null;
    const inserted = await db
      .prepare(
        `INSERT INTO notification_events
           (id, household_id, type, payload, actor_user_id, dedupe_key, request_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (household_id, dedupe_key) WHERE dedupe_key IS NOT NULL
         DO NOTHING
         RETURNING id`,
      )
      .get(
        eventId,
        input.householdId,
        input.type,
        payload,
        input.actorUserId ?? null,
        input.dedupeKey ?? null,
        requestId,
      );

    // No row back means the dedupe key already recorded this fact; the fanout
    // already happened (or is about to be skipped) and must not repeat.
    if (!inserted) {
      return { published: false, deduped: true, recipients: 0 };
    }

    const fanout = await db
      .prepare(
        `INSERT INTO notifications (id, event_id, household_id, recipient_user_id, request_id)
         SELECT 'ntf-' || gen_random_uuid(), ?, ?, r.user_id, ?
           FROM (${recipients.sql}) r`,
      )
      .run(eventId, input.householdId, requestId, ...recipients.params);

    return { published: true, deduped: false, recipients: fanout.rowCount };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logError("publishNotification failed", { error: message });
    return { published: false, deduped: false, recipients: 0, error: message };
  }
}
