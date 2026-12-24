/**
 * Household invite invalidation and photo deletion: the two admin endpoints
 * that only appear behind the household panel and job pages.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { getDb, resetDb } from "@/db";
import { TestHarness } from "./harness";
import { addHouseholdMember, signInAndGetHousehold } from "./fixtures";

describe("Invite codes", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("lists invites for the parent and lets them invalidate a code", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent);
    const generated = await parent.invokeHandler("/api/household/join/generate-code", "POST", {});
    expect(generated.status).toBe(200);
    const code = generated.body.invite.code as string;

    const listed = await parent.invokeHandler(`/api/household/join?householdId=${householdId}`, "GET");
    expect(listed.status).toBe(200);
    expect(listed.body.invites.map((invite: any) => invite.code)).toContain(code);

    const removed = await parent.invokeHandler("/api/household/join/[code]", "DELETE", undefined, { code });
    expect(removed.status).toBe(200);
    expect(removed.body).toEqual({ ok: true });

    const invite = await getDb().prepare(`select id from invites where code = ?`).get(code);
    expect(invite).toBeUndefined();

    const after = await parent.invokeHandler(`/api/household/join?householdId=${householdId}`, "GET");
    expect(after.body.invites.map((invite: any) => invite.code)).not.toContain(code);

    const missing = await parent.invokeHandler("/api/household/join/[code]", "DELETE", undefined, { code });
    expect(missing.status).toBe(404);
  });

  it("refuses children, other households, and unauthenticated callers", async () => {
    const parent = new TestHarness();
    const { householdId } = await signInAndGetHousehold(parent, "parent-a@choretle.dev");
    const code = (await parent.invokeHandler("/api/household/join/generate-code", "POST", {})).body.invite.code;

    const childId = await addHouseholdMember(householdId, "child", "Kid");
    const child = new TestHarness();
    await child.invokeHandler("/api/auth/signin", "POST", {
      email: `${childId}@choretle.dev`,
      password: "test",
    });
    expect((await child.invokeHandler("/api/household/join/[code]", "DELETE", undefined, { code })).status).toBe(403);
    expect((await child.invokeHandler(`/api/household/join?householdId=${householdId}`, "GET")).status).toBe(403);

    const other = new TestHarness();
    await signInAndGetHousehold(other, "parent-b@choretle.dev");
    // Tenant scope hides the other household's invite, so it reads as missing.
    expect((await other.invokeHandler("/api/household/join/[code]", "DELETE", undefined, { code })).status).toBe(404);

    expect(
      (await new TestHarness().invokeHandler("/api/household/join/[code]", "DELETE", undefined, { code })).status,
    ).toBe(401);

    // Still present: none of the refused calls deleted it.
    expect(await getDb().prepare(`select id from invites where code = ?`).get(code)).toBeTruthy();
  });

  it("validates the householdId query for the invite list", async () => {
    const parent = new TestHarness();
    await signInAndGetHousehold(parent);
    const res = await parent.invokeHandler("/api/household/join", "GET");
    expect(res.status).toBe(400);
  });
});

describe("DELETE /api/photos/[photoId]", () => {
  beforeEach(async () => {
    await resetDb();
  });

  async function seedPhoto(householdId: string): Promise<string> {
    const id = `photo-${randomUUID()}`;
    await getDb()
      .prepare(
        `insert into photos (id, household_id, object_type, object_id, url, title)
         values (?, ?, 'job', ?, ?, 'Proof')`,
      )
      .run(id, householdId, `job-${randomUUID()}`, "https://example.test/photo.jpg");
    return id;
  }

  it("deletes only photos belonging to the caller's household", async () => {
    const owner = new TestHarness();
    const { householdId } = await signInAndGetHousehold(owner, "owner@choretle.dev");
    const photoId = await seedPhoto(householdId);

    const other = new TestHarness();
    await signInAndGetHousehold(other, "other@choretle.dev");
    expect(
      (await other.invokeHandler("/api/photos/[photoId]", "DELETE", undefined, { photoId })).status,
    ).toBe(404);
    expect(
      (await new TestHarness().invokeHandler("/api/photos/[photoId]", "DELETE", undefined, { photoId })).status,
    ).toBe(401);
    expect(await getDb().prepare(`select id from photos where id = ?`).get(photoId)).toBeTruthy();

    const deleted = await owner.invokeHandler("/api/photos/[photoId]", "DELETE", undefined, { photoId });
    expect(deleted.status).toBe(200);
    expect(deleted.body).toEqual({ success: true });
    expect(await getDb().prepare(`select id from photos where id = ?`).get(photoId)).toBeUndefined();

    const again = await owner.invokeHandler("/api/photos/[photoId]", "DELETE", undefined, { photoId });
    expect(again.status).toBe(404);
  });
});
