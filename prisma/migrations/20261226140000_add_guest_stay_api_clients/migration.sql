-- Unified Guest Stay Registry (UGSR) — Phase 4 (P05), Dec 2026.
-- Three new, additive tables for the Secure Guest Stay v1 API. No existing table is
-- touched: ApiClient/ApiClientProperty/ApiAccessLog are a brand-new external-client
-- credential + audit surface, never consulted by availability.ts, booking-amendment.ts's
-- eligibility logic, or external-calendar-sync.ts.
-- See docs/claude/HIL_FEAT_Unified_Guest_Stay_Registry.md §3.2, §7.
-- Expand-only: old code (which doesn't know any of these tables exist) keeps working
-- unmodified.

-- CreateTable
CREATE TABLE `ApiClient` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `name` VARCHAR(191) NOT NULL,
    `clientKey` VARCHAR(191) NOT NULL,
    `hashedSecret` VARCHAR(191) NOT NULL,
    `secretSalt` VARCHAR(191) NOT NULL,
    `revokedAt` DATETIME(3) NULL,
    `createdById` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `ApiClient_clientKey_key`(`clientKey`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ApiClientProperty` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `apiClientId` INTEGER NOT NULL,
    `propertyId` INTEGER NOT NULL,

    UNIQUE INDEX `ApiClientProperty_apiClientId_propertyId_key`(`apiClientId`, `propertyId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ApiAccessLog` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `apiClientId` INTEGER NULL,
    `propertyId` INTEGER NULL,
    `outcome` VARCHAR(191) NOT NULL,
    `ipHash` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ApiAccessLog_apiClientId_createdAt_idx`(`apiClientId`, `createdAt`),
    INDEX `ApiAccessLog_createdAt_idx`(`createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `ApiClientProperty` ADD CONSTRAINT `ApiClientProperty_apiClientId_fkey` FOREIGN KEY (`apiClientId`) REFERENCES `ApiClient`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ApiClientProperty` ADD CONSTRAINT `ApiClientProperty_propertyId_fkey` FOREIGN KEY (`propertyId`) REFERENCES `Property`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ApiAccessLog` ADD CONSTRAINT `ApiAccessLog_apiClientId_fkey` FOREIGN KEY (`apiClientId`) REFERENCES `ApiClient`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
