-- Unified Guest Stay Registry (UGSR) — Phase 1 (P02), Dec 2026.
-- Two new, additive tables. No existing table is touched: GuestStay is a one-way,
-- denormalized projection of Booking / ExternalCalendarEvent, kept in sync by
-- src/lib/guest-stay-sync.ts — it is never consulted by availability.ts,
-- booking-amendment.ts's eligibility logic, or external-calendar-sync.ts (DEC-002 unchanged).
-- See docs/claude/HIL_FEAT_Unified_Guest_Stay_Registry.md §3.
-- Expand-only: old code (which doesn't know either table exists) keeps working unmodified.

-- CreateTable
CREATE TABLE `GuestStay` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `publicId` VARCHAR(191) NOT NULL,
    `sourceChannel` VARCHAR(191) NOT NULL,
    `bookingId` INTEGER NULL,
    `externalCalendarEventId` INTEGER NULL,
    `mergedIntoStayId` INTEGER NULL,
    `propertyId` INTEGER NOT NULL,
    `guestFirstName` VARCHAR(191) NULL,
    `guestLastName` VARCHAR(191) NULL,
    `guestPhone` VARCHAR(191) NULL,
    `guestEmail` VARCHAR(191) NULL,
    `guestCount` INTEGER NULL,
    `checkInDate` DATETIME(3) NULL,
    `checkOutDate` DATETIME(3) NULL,
    `actualCheckInAt` DATETIME(3) NULL,
    `actualCheckOutAt` DATETIME(3) NULL,
    `reservationStatus` VARCHAR(191) NOT NULL DEFAULT 'needs_review',
    `needsReviewReason` TEXT NULL,
    `externalReservationCode` VARCHAR(191) NULL,
    `lockAssignmentStatus` VARCHAR(191) NOT NULL DEFAULT 'unassigned',
    `welcomeMessage` TEXT NULL,
    `dataCompletenessStatus` VARCHAR(191) NOT NULL DEFAULT 'minimal',
    `fieldProvenance` TEXT NULL,
    `lastSyncedFromSourceAt` DATETIME(3) NULL,
    `createdById` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `GuestStay_publicId_key`(`publicId`),
    UNIQUE INDEX `GuestStay_bookingId_key`(`bookingId`),
    UNIQUE INDEX `GuestStay_externalCalendarEventId_key`(`externalCalendarEventId`),
    INDEX `GuestStay_property_status_dates_idx`(`propertyId`, `reservationStatus`, `checkInDate`, `checkOutDate`),
    INDEX `GuestStay_sourceChannel_idx`(`sourceChannel`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `GuestStayAccessCredential` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `guestStayId` INTEGER NOT NULL,
    `provider` VARCHAR(191) NOT NULL,
    `credentialRef` VARCHAR(191) NOT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'unassigned',
    `assignedAt` DATETIME(3) NULL,
    `revokedAt` DATETIME(3) NULL,
    `assignedById` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `GuestStayAccessCredential_guestStayId_key`(`guestStayId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `GuestStay` ADD CONSTRAINT `GuestStay_bookingId_fkey` FOREIGN KEY (`bookingId`) REFERENCES `Booking`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `GuestStay` ADD CONSTRAINT `GuestStay_externalCalendarEventId_fkey` FOREIGN KEY (`externalCalendarEventId`) REFERENCES `ExternalCalendarEvent`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `GuestStay` ADD CONSTRAINT `GuestStay_mergedIntoStayId_fkey` FOREIGN KEY (`mergedIntoStayId`) REFERENCES `GuestStay`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `GuestStay` ADD CONSTRAINT `GuestStay_propertyId_fkey` FOREIGN KEY (`propertyId`) REFERENCES `Property`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `GuestStayAccessCredential` ADD CONSTRAINT `GuestStayAccessCredential_guestStayId_fkey` FOREIGN KEY (`guestStayId`) REFERENCES `GuestStay`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
