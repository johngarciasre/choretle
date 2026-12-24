/**
 * D13: whether a non-leader sees the household's work or only their own.
 *
 * `households.restricted_board_scope` is `'own'` by default: a helper's board,
 * dashboard block and profile show their own work, and the household's other
 * members' work stays out of them. A household that wants a shared board flips
 * the setting to `'household'`.
 *
 * Two rules this file exists to keep in one place:
 *
 *   - The question is asked through `isRestrictedSession()` (D26), never through
 *     a role string. Credential and authority are separate axes (D27): a PIN
 *     session is restricted whatever the person's role is, and an adult session
 *     is not restricted by this predicate.
 *   - The setting only ever *widens* a restricted session. A leader's board is
 *     today's behaviour and P7 does not change it; the leader surfaces already
 *     show the whole household (`/api/dashboard`'s leader block, reports).
 *
 * The open grab pool is visible either way: it belongs to nobody, so "only your
 * own work" cannot hide it.
 */

import { type AuthResult, isRestrictedSession } from "./auth";

export type BoardScope = "own" | "household";

/** Whatever is stored in the column, read back as one of the two legal values. */
export function normalizeBoardScope(value: unknown): BoardScope {
  return value === "household" ? "household" : "own";
}

/**
 * Does this session's board show the whole household?
 *
 * False for a leader (their board is unchanged by the setting) and false for a
 * restricted session in a household on `'own'`.
 */
export function seesHouseholdBoard(auth: AuthResult | null, scope: unknown): boolean {
  return isRestrictedSession(auth) && normalizeBoardScope(scope) === "household";
}

/**
 * Is this restricted session limited to its own record? The profile route's
 * gate: a restricted session on `'own'` reads only its own profile.
 */
export function isOwnRecordOnly(auth: AuthResult | null, scope: unknown): boolean {
  return isRestrictedSession(auth) && !seesHouseholdBoard(auth, scope);
}
