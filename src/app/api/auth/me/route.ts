import { withTenant } from "@/lib/with-tenant";
import { withRoute } from "@/lib/metrics";
import { NextRequest, NextResponse } from "next/server";
import { verifyAuth, verifyPicker, canApprove, canAuthor } from "@/lib/auth";
import { getDb } from "@/db";
import { error } from "@/lib/logger.server";
import { noCache } from "@/lib/http";
import { suspendTenant } from "@/db/tenant";
import { getMembershipFor } from "@/lib/membership";
import { getHouseholdPointsSettings } from "@/lib/points/settings";

/**
 * Identity for the current request. Resolves adults (Supabase / dev cookie),
 * PIN sessions (kid, tablet adult) and picker tablets, which only ever learn the
 * household name so the lobby screen has something to render.
 */
async function GET(request: NextRequest) {
  try {
    const auth = await verifyAuth(request);

    if (!auth) {
      const picker = await verifyPicker(request);
      if (picker) {
        const household = (await getDb()
          .prepare(`select name, theme from households where id = ?`)
          .get(picker.householdId)) as { name?: string; theme?: string } | undefined;
        return noCache(
          NextResponse.json({
            authenticated: false,
            picker: {
              householdId: picker.householdId,
              householdName: household?.name ?? null,
              householdTheme: household?.theme || "coral",
            },
          }),
        );
      }
      return noCache(NextResponse.json({ authenticated: false }));
    }

    const db = getDb();
    const user = (await db
      .prepare(`select id, email, name from users where id = ?`)
      .get(auth.userId)) as { id: string; email: string | null; name: string } | undefined;
    const household = (await db
      .prepare(`select id, name, theme, timezone from households where id = ?`)
      .get(auth.householdId)) as { id: string; name: string; theme?: string; timezone?: string } | undefined;
    const membership = await getMembershipFor(auth.userId, auth.householdId);
    // Effective flags for the household: `leaderboardEnabled` is already false
    // while points are off. Every page reads these instead of re-deriving them.
    const pointsSettings = await getHouseholdPointsSettings(auth.householdId);

    // Every household this person can act in, so the UI can offer a switcher.
    // Cross-household by definition, and scoped to the caller's own memberships.
    const households = (await suspendTenant(() =>
      db
        .prepare(
          `select m.household_id, m.role, h.name
             from memberships m
             join households h on h.id = m.household_id
            where m.user_id = ?
            order by m.joined_at asc`,
        )
        .all(auth.userId),
    )) as { household_id: string; role: string; name: string }[];

    return noCache(
      NextResponse.json({
        authenticated: true,
        user: {
          id: auth.userId,
          email: user?.email ?? null,
          name: user?.name ?? "",
          role: auth.role,
        },
        householdId: auth.householdId,
        householdName: household?.name ?? null,
        householdTheme: household?.theme || "coral",
        householdTimezone: household?.timezone || "America/Los_Angeles",
        role: auth.role,
        membershipId: auth.membershipId,
        kind: auth.kind,
        // Authority, resolved by the same predicate the routes use (D26), so a
        // client never has to re-derive "may I configure this household?" from
        // the role string.
        canAuthor: canAuthor(auth),
        canApprove: canApprove(auth),
        // P4b-iii: one place for the household's points/leaderboard visibility.
        pointsEnabled: pointsSettings.pointsEnabled,
        leaderboardEnabled: pointsSettings.leaderboardEnabled,
        // The un-complete dialog defaults its Waive box to this leader's last
        // choice (points-economy plan §2.5).
        lastWaiveUncompletionPenalty: membership?.lastWaiveUncompletionPenalty ?? 0,
        households: households.map((row) => ({ id: row.household_id, name: row.name, role: row.role })),
      }),
    );
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Auth/me GET failed");
    return NextResponse.json({ error: "Failed to get auth status" }, { status: 500 });
  }
}

const GET_impl = withRoute("GET /api/auth/me", withTenant(GET));
export { GET_impl as GET };
