import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import type { Session } from "next-auth";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { logAction } from "@/lib/log";
import { UnexpectedContentError } from "@/lib/property-content-fixes";
import {
  B34_PROPERTIES,
  planB34CapacityFixes,
  type CapacityPlan,
  type PropertyContentRow,
} from "@/lib/b34-capacity-fixes";

/**
 * TEMPORARY one-off admin route (DEC-012) — corrects the superseded B34
 * guest-capacity/bed wording ("sleeps 5"/"up to 9", sofa bed/roll-out) in the
 * 2 B34 properties' content fields on production, which can't be reached
 * from outside Vercel. Owner-confirmed 2026-12-06: Property.maxGuests is
 * already correct (Cozy 6, Spacious 10) — this route only corrects the TEXT
 * to match. Does not touch B38/Mickey, pricing, booking, includedGuests, the
 * extra-guest fee, or reviews/testimonials — none of those are readable or
 * writable through this route or src/lib/b34-capacity-fixes.ts. DELETE THIS
 * FILE once the run is confirmed. Do not generalize it.
 *
 * All planning and safety checks live in the pure, unit-tested
 * src/lib/b34-capacity-fixes.ts: exact {id, slug} assertions for the 2 B34
 * properties, targeted exact-match replacements only (never a whole-field
 * overwrite — a plain-text substring table for prose fields, a whole-array-
 * element swap for structurally-changed JSON array entries, and a narrow
 * maxGuests-only number swap for housePolicies), and any residual stale
 * wording aborts the whole run.
 *
 * GET  → dry run (read-only): per-property/per-field excerpts, full proposed
 *        values, change count, planHash. Never writes.
 * POST → body {"confirm":"APPLY-B34-CAPACITY","planHash":"<from GET>"}.
 *        Recomputes the plan; 409 if the hash differs (data changed since
 *        review) or any assertion fails; one $transaction; re-scans and
 *        returns the verification; revalidates the public listing cache.
 *        Nothing to do → no write (idempotent).
 *
 * Owner, logged into /admin in the same browser, devtools console:
 *   await (await fetch("/api/admin/dev/fix-b34-capacity")).json()
 *   await (await fetch("/api/admin/dev/fix-b34-capacity", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ confirm: "APPLY-B34-CAPACITY", planHash: "<planHash from GET>" }) })).json()
 */

export const dynamic = "force-dynamic";

const APPLY_B34_CAPACITY_CONFIRM = "APPLY-B34-CAPACITY";

const SELECT = {
  id: true,
  slug: true,
  seoTitle: true,
  seoDescription: true,
  tagline: true,
  heroSummary: true,
  description: true,
  bestForSegments: true,
  amenityDetails: true,
  propertyFaqs: true,
  housePolicies: true,
} as const;

async function loadRows(): Promise<PropertyContentRow[]> {
  return prisma.property.findMany({
    where: { id: { in: B34_PROPERTIES.map((p) => p.id) } },
    select: SELECT,
  });
}

async function buildPlan(): Promise<{ plan: CapacityPlan } | { error: string }> {
  try {
    const rows = await loadRows();
    return { plan: planB34CapacityFixes(rows) };
  } catch (e) {
    if (e instanceof UnexpectedContentError) return { error: e.message };
    throw e;
  }
}

function describePlan(plan: CapacityPlan) {
  return {
    planHash: plan.planHash,
    totalFieldChanges: plan.changes.length,
    propertiesAffected: plan.updates.length,
    changes: plan.changes.map((c) => ({
      id: c.id,
      slug: c.slug,
      field: c.field,
      replacements: c.fragments,
      excerpt: c.excerpt,
      proposedValue: c.after,
    })),
  };
}

// Both branches declare both keys (one of them `null`) rather than making
// either optional — same reasoning as src/app/api/admin/dev/fix-b34-speed's
// (now-removed) requireAdmin: narrowing an optional-vs-required key via
// `"x" in obj` did not reliably exclude the other branch in this TypeScript
// version.
type AdminGate = { response: NextResponse; session: null } | { response: null; session: Session };

async function requireAdmin(): Promise<AdminGate> {
  const session = await auth();
  if (!session) return { response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }), session: null };
  if ((session.user.role ?? "admin") !== "admin") {
    return { response: NextResponse.json({ error: "Forbidden — admin only" }, { status: 403 }), session: null };
  }
  return { response: null, session };
}

export async function GET() {
  const gate = await requireAdmin();
  if (gate.response) return gate.response;

  const result = await buildPlan();
  if ("error" in result) {
    return NextResponse.json({ dryRun: true, clearToExecute: false, error: result.error }, { status: 409 });
  }
  return NextResponse.json({
    dryRun: true,
    clearToExecute: result.plan.changes.length > 0,
    nothingToDo: result.plan.changes.length === 0,
    confirmWith: { confirm: APPLY_B34_CAPACITY_CONFIRM, planHash: result.plan.planHash },
    ...describePlan(result.plan),
  });
}

export async function POST(req: Request) {
  const gate = await requireAdmin();
  if (gate.response) return gate.response;
  const { session } = gate;

  let body: unknown = null;
  try {
    body = await req.json();
  } catch {
    body = null;
  }

  const result = await buildPlan();
  if ("error" in result) {
    return NextResponse.json({ error: "Aborted — unexpected content, nothing written", detail: result.error }, { status: 409 });
  }
  const { plan } = result;

  if (!body || typeof body !== "object") {
    return NextResponse.json(
      { error: `JSON body required: {"confirm":"${APPLY_B34_CAPACITY_CONFIRM}","planHash":"<from GET>"}` },
      { status: 400 }
    );
  }
  const { confirm, planHash } = body as { confirm?: unknown; planHash?: unknown };
  if (confirm !== APPLY_B34_CAPACITY_CONFIRM) {
    return NextResponse.json({ error: `Missing or wrong confirm — expected "${APPLY_B34_CAPACITY_CONFIRM}".` }, { status: 400 });
  }
  if (typeof planHash !== "string" || planHash.length === 0) {
    return NextResponse.json({ error: "Missing planHash — run GET first and pass its planHash." }, { status: 400 });
  }
  if (planHash !== plan.planHash) {
    return NextResponse.json(
      { error: `planHash mismatch (sent ${planHash}, current ${plan.planHash}) — the data changed since the dry run. Re-run GET and review again.` },
      { status: 409 }
    );
  }

  if (plan.updates.length === 0) {
    return NextResponse.json({ success: true, nothingToDo: true, message: "Already clean — nothing written." });
  }

  await prisma.$transaction(plan.updates.map((u) => prisma.property.update({ where: { id: u.id }, data: u.data })));

  // Re-scan after the write: must plan zero changes and raise no unexpected content.
  let verification: { ok: boolean; remainingChanges?: number; error?: string };
  const after = await buildPlan();
  if ("error" in after) verification = { ok: false, error: after.error };
  else verification = { ok: after.plan.changes.length === 0, remainingChanges: after.plan.changes.length };

  // The property detail pages (/properties/[slug]) are already `force-dynamic`
  // (see src/app/properties/[slug]/page.tsx), so they read the new value on
  // their very next request regardless. revalidatePath is still called for
  // both, in case that ever changes. The homepage grid / /properties /
  // sitemap / JSON feed sit behind listings.ts's unstable_cache (tag
  // "public-listings", up to 1h) and catch up within the hour, same trade
  // every other admin property edit already makes — see the b34-speed-fixes
  // route's own note on this (now removed, same reasoning preserved here).
  for (const slug of B34_PROPERTIES.map((p) => p.slug)) revalidatePath(`/properties/${slug}`);

  await logAction({
    actor: session.user.name ?? "Admin",
    actorRole: "admin",
    actorId: parseInt(session.user.id),
    action: `B34 capacity/bed content fix: ${plan.changes.length} field(s) on ${plan.updates.length} properties (sleeps 5/9 -> sleeps 6/10, sofa bed/roll-out -> IKEA daybed)`,
    module: "properties",
    target: plan.updates.map((u) => `property-${u.id}`).join(","),
    metadata: {
      planHash: plan.planHash,
      verification,
      changes: plan.changes.map((c) => ({ id: c.id, slug: c.slug, field: c.field, replacements: c.fragments })),
    },
  });

  return NextResponse.json(
    {
      success: verification.ok,
      planHash: plan.planHash,
      written: plan.changes.map((c) => ({ id: c.id, slug: c.slug, field: c.field, replacements: c.fragments })),
      verification,
    },
    { status: verification.ok ? 200 : 500 }
  );
}

