-- Admin Reports — Payroll (Phase 1), Jan 2027. See DEC-050 and
-- docs/claude/HIL_FEAT_Admin_Payroll_Report.md.
--
-- Additive only: one new boolean column on the existing AdminPermission table (same
-- pattern as the 8 existing boolean modules, e.g. guestStays), and two new tables. No
-- existing row is affected — the DEFAULT false backfills every current AdminPermission row
-- to "off". Expand-only: old code (which doesn't know any of this exists) keeps working
-- unmodified.

-- AlterTable
ALTER TABLE `AdminPermission` ADD COLUMN `reports` BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE `PayrollRun` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `runKey` VARCHAR(191) NOT NULL,
    `year` INTEGER NOT NULL,
    `month` INTEGER NOT NULL,
    `half` INTEGER NOT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'draft',
    `totalNights` INTEGER NOT NULL DEFAULT 0,
    `generatedAt` DATETIME(3) NULL,
    `generatedById` INTEGER NULL,
    `lockedAt` DATETIME(3) NULL,
    `lockedById` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `PayrollRun_runKey_key`(`runKey`),
    INDEX `PayrollRun_year_month_half_idx`(`year`, `month`, `half`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `PayrollRunRow` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `payrollRunId` INTEGER NOT NULL,
    `guestStayId` INTEGER NULL,
    `sortIndex` INTEGER NOT NULL DEFAULT 0,
    `confirmationCode` VARCHAR(191) NOT NULL,
    `bookingDate` DATETIME(3) NOT NULL,
    `startDate` DATETIME(3) NOT NULL,
    `endDate` DATETIME(3) NOT NULL,
    `nights` INTEGER NOT NULL,
    `guestName` VARCHAR(191) NOT NULL,
    `listing` VARCHAR(191) NOT NULL,

    INDEX `PayrollRunRow_payrollRunId_sortIndex_idx`(`payrollRunId`, `sortIndex`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `PayrollRunRow` ADD CONSTRAINT `PayrollRunRow_payrollRunId_fkey` FOREIGN KEY (`payrollRunId`) REFERENCES `PayrollRun`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
