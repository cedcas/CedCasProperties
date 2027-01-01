import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { checkPermission, permissionDenied } from "@/lib/admin-permissions";
import { getIpFromRequest, logAction } from "@/lib/log";
import { parseRunKey } from "@/lib/payroll/allocate-nights";
import { saveGeneratedRun, PayrollAdminError } from "@/lib/payroll-admin";

/**
 * POST /api/admin/reports/payroll/[runKey] — generate/regenerate a draft, or (with
 * `lock: true`) generate-and-lock a run directly. The same underlying rule covers both the
 * admin "Generate/regenerate" action (`lock: false`, refuses only an already-locked run —
 * regenerating replaces its draft rows) and the "backfill a past run" action (`lock: true`,
 * same refusal, used for a run the auto-save cron never got to). See DEC-050.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ runKey: string }> }) {
  const permission = await checkPermission("reports");
  if (!permission.ok) return permissionDenied(permission);

  const { runKey } = await params;
  let parts;
  try {
    parts = parseRunKey(runKey);
  } catch {
    return NextResponse.json({ error: "Invalid run key." }, { status: 400 });
  }

  let lock = false;
  try {
    const body = await req.json();
    if (body && typeof body === "object" && typeof body.lock === "boolean") lock = body.lock;
  } catch {
    // No body (or not JSON) — default to generating an unlocked draft.
  }

  try {
    const run = await saveGeneratedRun(parts, { lock, actorId: permission.actor.id });

    await logAction({
      actor: permission.actor.name,
      actorRole: permission.actor.role,
      actorId: permission.actor.id,
      action: `${lock ? "Generated and locked" : "Generated"} payroll run ${runKey}`,
      module: "payroll",
      target: runKey,
      ipAddress: getIpFromRequest(req),
      metadata: { runKey, lock, totalNights: run.totalNights },
    });

    try {
      revalidatePath("/admin/reports/payroll");
      revalidatePath(`/admin/reports/payroll/${runKey}`);
    } catch {
      // Not in a request scope (tests) — nothing to refresh.
    }

    return NextResponse.json(run);
  } catch (err) {
    if (err instanceof PayrollAdminError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
    }
    console.error("[payroll] generate failed:", err);
    return NextResponse.json({ error: "Could not generate this run." }, { status: 500 });
  }
}
