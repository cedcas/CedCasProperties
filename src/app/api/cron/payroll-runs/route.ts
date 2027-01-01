import { NextResponse } from "next/server";
import { todayInManila } from "@/lib/dates";
import { runToGenerateForManilaToday, formatRunKey } from "@/lib/payroll/allocate-nights";
import { saveGeneratedRun, PayrollAdminError } from "@/lib/payroll-admin";

/**
 * Admin Reports — Payroll (Phase 1), Jan 2027. Auto-save-and-lock cron (DEC-050).
 *
 * Vercel Cron cannot express "the 15th and the last day of the month," so this runs every
 * day at 15:00 UTC (11:00 PM Asia/Manila — `vercel.json`) and only does anything on the two
 * days that matter: the 15th locks that month's 1st-half run, and the last calendar day
 * (28/29/30/31) locks its 2nd-half run. Late in the Manila day so a same-day stay created
 * earlier that day is still included. See `runToGenerateForManilaToday`.
 *
 * Idempotent and safe to invoke twice: `saveGeneratedRun` with `lock: true` refuses to touch
 * a run that is already locked (PayrollAdminError, swallowed here as a no-op), so a repeat
 * invocation the same day — or any day after — never overwrites a locked snapshot.
 *
 * Same non-fail-closed auth convention as the other DB-only crons (checkout-abandonment,
 * booking-requests) — unlike sync-airbnb-emails, this never reads a mailbox, so a missing
 * `CRON_SECRET` falls back to "no check configured yet" rather than a hard 401.
 */
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const authHeader = req.headers.get("authorization");
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret && authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const parts = runToGenerateForManilaToday(todayInManila());
  if (!parts) {
    return NextResponse.json({ skipped: true, reason: "not_a_run_boundary_day" });
  }

  const runKey = formatRunKey(parts);
  try {
    const run = await saveGeneratedRun(parts, { lock: true, actorId: null });
    console.log("[cron] payroll-runs: locked", runKey);
    return NextResponse.json({ runKey, locked: true, totalNights: run.totalNights });
  } catch (err) {
    if (err instanceof PayrollAdminError && err.code === "already_locked") {
      console.log("[cron] payroll-runs: already locked", runKey);
      return NextResponse.json({ runKey, locked: true, alreadyLocked: true });
    }
    console.error("[cron] payroll-runs failed:", err);
    return NextResponse.json({ error: "generate_failed" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  return GET(req);
}
