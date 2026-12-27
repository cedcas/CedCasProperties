-- Unified Guest Stay Registry (UGSR) — Phase 5 (P06), Dec 2026.
-- One new, additive table for Airbnb reservation-email dedupe/audit. No existing table is
-- touched: ProcessedAirbnbEmail is never consulted by availability.ts, booking-amendment.ts's
-- eligibility logic, or external-calendar-sync.ts.
-- See docs/claude/HIL_FEAT_Unified_Guest_Stay_Registry.md §3.2, §8, DEC-049.
-- Expand-only: old code (which doesn't know this table exists) keeps working unmodified.
--
-- messageId keeps its full VARCHAR(998) width (RFC 5322's own Message-ID bound) but the
-- UNIQUE INDEX below only covers a 768-character prefix — a full-width unique index over
-- 998 utf8mb4 characters (3992 bytes) would exceed InnoDB's 3072-byte key-length cap, the
-- same prefix-length gotcha already documented for GuestMessage.messageId in
-- docs/HIL_MIGRATION_RUNBOOK.md's review checklist.

-- CreateTable
CREATE TABLE `ProcessedAirbnbEmail` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `messageId` VARCHAR(998) NOT NULL,
    `classification` VARCHAR(191) NOT NULL,
    `outcome` VARCHAR(191) NOT NULL DEFAULT 'recorded',
    `matchedGuestStayId` INTEGER NULL,
    `processedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `rawExtract` TEXT NULL,

    UNIQUE INDEX `ProcessedAirbnbEmail_messageId_key`(`messageId`(768)),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
