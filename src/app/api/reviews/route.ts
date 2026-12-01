import { withTenant } from "@/lib/with-tenant";
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db";
import { error } from "@/lib/logger.server";
import { verifyAuth } from "@/lib/auth";

async function GET(request: NextRequest) {
  try {
    const auth = await verifyAuth(request);
    if (!auth) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    const householdId = auth.householdId;
    const { searchParams } = new URL(request.url);
    const status = searchParams.get("status");

    const rawDb = getDb();
    if (!rawDb) return NextResponse.json({ error: "Database not available" }, { status: 503 });

    let sql: string;
    const params: any[] = [householdId];
    if (status) {
      sql = `SELECT r.*, j.name as job_name, u.name as reviewer_name FROM reviews r LEFT JOIN jobs j ON r.job_id = j.id LEFT JOIN users u ON r.reviewer_id = u.id WHERE r.household_id = ? AND r.status = ? ORDER BY r.created_at DESC`;
      params.push(status);
    } else {
      sql = `SELECT r.*, j.name as job_name, u.name as reviewer_name FROM reviews r LEFT JOIN jobs j ON r.job_id = j.id LEFT JOIN users u ON r.reviewer_id = u.id WHERE r.household_id = ? ORDER BY r.created_at DESC`;
    }

    const reviews = await rawDb.prepare(sql).all(...params) as any[];
    return NextResponse.json(reviews);
  } catch (err) {
    error({ err: String(err), stack: (err as Error).stack }, "Get reviews failed");
    return NextResponse.json({ error: "Failed to fetch reviews" }, { status: 500 });
  }
}

// A review is created by submitting work (`PUT /api/jobs/[jobId]`), never by
// hand: the old POST let any adult name anyone as reviewer. There is no POST
// here on purpose, and the review queue page only reads (GET).

const GET_impl = withTenant(GET);
export { GET_impl as GET };
