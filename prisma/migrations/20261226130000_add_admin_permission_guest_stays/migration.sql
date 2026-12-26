-- Unified Guest Stay Registry (UGSR) — Phase 3 (P04), Dec 2026.
-- One additive column: AdminPermission.guestStays. Gates every /admin/guest-stays route
-- and page, and lock-credential admin actions (same module, same convention as the 7
-- existing AdminPermission boolean columns, e.g. promoCodes). No existing row is affected
-- — the DEFAULT false backfills every current AdminPermission row to "off", matching the
-- "safe by default" convention used elsewhere in this schema (e.g. InventoryGroup.isActive).
-- See docs/claude/HIL_FEAT_Unified_Guest_Stay_Registry.md §6.1, §10, §12 item 6.

-- AlterTable
ALTER TABLE `AdminPermission` ADD COLUMN `guestStays` BOOLEAN NOT NULL DEFAULT false;
