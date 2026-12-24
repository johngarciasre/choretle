/**
 * P7 (§10): the backlog split.
 *
 * The thing these tests exist to protect: **today's work is not backlog.** A
 * generated job is stamped with the UTC midnight of its day, and the suite's
 * household zones are west of UTC, so any instant comparison against the
 * household's local midnight would file every one of today's chores under
 * "older" each morning. The split therefore compares day keys.
 */
import { describe, expect, it } from "vitest";
import { backlogCounts, dueDayKey, isBacklogged, splitBacklog } from "./backlog";

const TODAY = "2026-12-01"; // a Tuesday

const job = (status: string, due: string | null) => ({ status, due_date: due });

describe("dueDayKey", () => {
  it("reads a due instant as the UTC day it was stamped with", () => {
    expect(dueDayKey("2026-11-29T00:00:00.000Z")).toBe("2026-11-29");
    expect(dueDayKey(new Date("2026-11-29T23:59:59.000Z"))).toBe("2026-11-29");
  });

  it("treats a missing or unparseable date as undated", () => {
    expect(dueDayKey(null)).toBeNull();
    expect(dueDayKey(undefined)).toBeNull();
    expect(dueDayKey("")).toBeNull();
    expect(dueDayKey("not a date")).toBeNull();
  });
});

describe("isBacklogged", () => {
  it("is true for open work due before the household's today", () => {
    expect(isBacklogged(job("todo", "2026-11-30T00:00:00.000Z"), TODAY)).toBe(true);
    expect(isBacklogged(job("doing", "2026-11-20T00:00:00.000Z"), TODAY)).toBe(true);
  });

  it("is false for work due today, however it is stamped", () => {
    // Today's generated work is stamped at UTC midnight, which is *before* local
    // midnight anywhere west of UTC. Comparing instants would backlog it.
    expect(isBacklogged(job("todo", "2026-12-01T00:00:00.000Z"), TODAY)).toBe(false);
    expect(isBacklogged(job("todo", "2026-12-01T00:00:01.000Z"), TODAY)).toBe(false);
  });

  it("is false for future work", () => {
    expect(isBacklogged(job("todo", "2026-12-02T00:00:00.000Z"), TODAY)).toBe(false);
  });

  it("classifies around local midnight by day, not by hour", () => {
    // 23:59 on the 30th is yesterday's chore; 00:01 on the 1st is today's.
    expect(isBacklogged(job("todo", "2026-11-30T23:59:00.000Z"), TODAY)).toBe(true);
    expect(isBacklogged(job("todo", "2026-12-01T00:01:00.000Z"), TODAY)).toBe(false);
  });

  it("never backlogs closed work or undated work", () => {
    expect(isBacklogged(job("done", "2026-11-01T00:00:00.000Z"), TODAY)).toBe(false);
    expect(isBacklogged(job("lost", "2026-11-01T00:00:00.000Z"), TODAY)).toBe(false);
    expect(isBacklogged(job("todo", null), TODAY)).toBe(false);
  });

  it("keeps submitted work on the board, not in the old-work pile", () => {
    // It is waiting on a leader, not on the person who handed it in.
    expect(isBacklogged(job("under_review", "2026-11-01T00:00:00.000Z"), TODAY)).toBe(false);
  });
});

describe("backlogCounts", () => {
  it("counts the three open statuses and totals them", () => {
    const counts = backlogCounts(
      [
        job("todo", "2026-11-29T00:00:00.000Z"),
        job("todo", "2026-11-30T00:00:00.000Z"),
        job("doing", "2026-11-28T00:00:00.000Z"),
        job("under_review", "2026-11-27T00:00:00.000Z"),
      ],
      TODAY,
    );
    expect(counts).toEqual({ todo: 2, doing: 1, under_review: 1, total: 4 });
  });

  it("counts only what is past due, so today's work never inflates the header", () => {
    const counts = backlogCounts(
      [job("todo", "2026-12-01T00:00:00.000Z"), job("doing", "2026-12-03T00:00:00.000Z")],
      TODAY,
    );
    expect(counts).toEqual({ todo: 0, doing: 0, under_review: 0, total: 0 });
  });

  it("ignores done and lost work entirely", () => {
    expect(
      backlogCounts(
        [job("done", "2026-11-01T00:00:00.000Z"), job("lost", "2026-11-01T00:00:00.000Z")],
        TODAY,
      ),
    ).toEqual({ todo: 0, doing: 0, under_review: 0, total: 0 });
  });
});

describe("splitBacklog", () => {
  const rows = [
    job("todo", "2026-11-30T00:00:00.000Z"),
    job("todo", "2026-12-01T00:00:00.000Z"),
    job("done", "2026-11-28T00:00:00.000Z"),
    job("under_review", "2026-11-27T00:00:00.000Z"),
    job("lost", "2026-11-26T00:00:00.000Z"),
  ];

  it("puts only past-due todo/doing work in the backlog", () => {
    const { backlog } = splitBacklog(rows, TODAY);
    expect(backlog.jobs.map((j) => j.due_date)).toEqual(["2026-11-30T00:00:00.000Z"]);
  });

  it("keeps done, submitted and today's work on the board", () => {
    const { jobs } = splitBacklog(rows, TODAY);
    expect(jobs.map((j) => j.due_date)).toEqual([
      "2026-12-01T00:00:00.000Z",
      "2026-11-28T00:00:00.000Z",
      "2026-11-27T00:00:00.000Z",
      "2026-11-26T00:00:00.000Z",
    ]);
  });

  it("counts submitted work without listing it", () => {
    const { backlog } = splitBacklog(rows, TODAY);
    expect(backlog.counts).toEqual({ todo: 1, doing: 0, under_review: 1, total: 2 });
    expect(backlog.jobs).toHaveLength(1);
  });

  it("preserves order and never drops a row", () => {
    const { jobs, backlog } = splitBacklog(rows, TODAY);
    expect(jobs.length + backlog.jobs.length).toBe(rows.length);
  });

  it("handles an empty list", () => {
    expect(splitBacklog([], TODAY)).toEqual({
      jobs: [],
      backlog: { jobs: [], counts: { todo: 0, doing: 0, under_review: 0, total: 0 } },
    });
  });
});
