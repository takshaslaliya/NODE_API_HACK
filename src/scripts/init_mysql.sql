-- SplitEase MySQL Schema Initialization Script

-- 1. Users Table
CREATE TABLE IF NOT EXISTS `users` (
    `id` VARCHAR(64) NOT NULL PRIMARY KEY,
    `username` VARCHAR(100) NOT NULL UNIQUE,
    `full_name` VARCHAR(255) NOT NULL,
    `email` VARCHAR(255) NOT NULL UNIQUE,
    `mobile_number` VARCHAR(30) NOT NULL,
    `password` VARCHAR(255) NOT NULL,
    `upi_id` VARCHAR(100) DEFAULT '',
    `email_verified` BOOLEAN DEFAULT FALSE,
    `role` VARCHAR(20) DEFAULT 'user',
    `profile_photo_url` TEXT,
    `profile_photo_delete_url` TEXT,
    `otp_code` VARCHAR(10) DEFAULT NULL,
    `otp_expires_at` BIGINT DEFAULT NULL,
    `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    `updated_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX `idx_users_email` (`email`),
    INDEX `idx_users_mobile` (`mobile_number`),
    INDEX `idx_users_username` (`username`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. Groups Table
CREATE TABLE IF NOT EXISTS `groups` (
    `id` VARCHAR(64) NOT NULL PRIMARY KEY,
    `name` VARCHAR(255) NOT NULL,
    `created_by` VARCHAR(64) NOT NULL,
    `description` TEXT,
    `parent_id` VARCHAR(64) DEFAULT NULL,
    `total_expense` DECIMAL(12, 2) DEFAULT 0.00,
    `group_photo_url` TEXT,
    `group_photo_delete_url` TEXT,
    `exclude_from_stats` BOOLEAN DEFAULT FALSE,
    `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    `updated_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX `idx_groups_created_by` (`created_by`),
    INDEX `idx_groups_parent_id` (`parent_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Group Members Table (Split & Settlement details)
CREATE TABLE IF NOT EXISTS `group_members` (
    `id` VARCHAR(64) NOT NULL PRIMARY KEY,
    `group_id` VARCHAR(64) NOT NULL,
    `user_id` VARCHAR(64) DEFAULT NULL,
    `added_by` VARCHAR(64) NOT NULL,
    `name` VARCHAR(255) NOT NULL,
    `phone_number` VARCHAR(30) NOT NULL,
    `is_registered` BOOLEAN DEFAULT FALSE,
    `expense_amount` DECIMAL(12, 2) DEFAULT 0.00,
    `is_paid` BOOLEAN DEFAULT FALSE,
    `paid_amount` DECIMAL(12, 2) DEFAULT 0.00,  -- partial payments received so far
    `upi_id` VARCHAR(100) DEFAULT '',
    `to_user_id` VARCHAR(64) DEFAULT '',
    `to_name` VARCHAR(255) DEFAULT '',
    `to_phone_number` VARCHAR(30) DEFAULT '',
    `to_upi_id` VARCHAR(100) DEFAULT '',
    `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    `updated_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX `idx_gm_group_id` (`group_id`),
    INDEX `idx_gm_user_id` (`user_id`),
    INDEX `idx_gm_phone_number` (`phone_number`),
    INDEX `idx_gm_to_user_id` (`to_user_id`),
    INDEX `idx_gm_to_phone` (`to_phone_number`),
    INDEX `idx_gm_added_by` (`added_by`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Personal Expenses Table
CREATE TABLE IF NOT EXISTS `personal_expenses` (
    `id` VARCHAR(64) NOT NULL PRIMARY KEY,
    `user_id` VARCHAR(64) NOT NULL,
    `name` VARCHAR(255) NOT NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `category` VARCHAR(100) DEFAULT 'General',
    `date` DATETIME NOT NULL,
    `is_spent` BOOLEAN DEFAULT TRUE,
    `description` TEXT,
    `is_paid` BOOLEAN DEFAULT FALSE,
    `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    `updated_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX `idx_pe_user_id` (`user_id`),
    INDEX `idx_pe_date` (`date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Notifications Table
CREATE TABLE IF NOT EXISTS `notifications` (
    `id` VARCHAR(64) NOT NULL PRIMARY KEY,
    `user_id` VARCHAR(64) NOT NULL,
    `title` VARCHAR(255) NOT NULL,
    `message` TEXT NOT NULL,
    `is_read` BOOLEAN DEFAULT FALSE,
    `scheduled_at` DATETIME DEFAULT NULL,
    `status` VARCHAR(50) DEFAULT 'sent',
    `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX `idx_notif_user_id` (`user_id`),
    INDEX `idx_notif_status_sched` (`status`, `scheduled_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. Achievements Table
CREATE TABLE IF NOT EXISTS `achievements` (
    `id` VARCHAR(64) NOT NULL PRIMARY KEY,
    `title` VARCHAR(255) NOT NULL,
    `description` TEXT,
    `type` VARCHAR(100) DEFAULT 'general',
    `gold_required` INT DEFAULT 1,
    `icon` VARCHAR(255) DEFAULT '',
    `points` INT DEFAULT 0,
    `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7. User Achievements Progress Table
CREATE TABLE IF NOT EXISTS `user_achievements` (
    `id` VARCHAR(64) NOT NULL PRIMARY KEY,
    `user_id` VARCHAR(64) NOT NULL,
    `achievement_id` VARCHAR(64) NOT NULL,
    `current_progress` INT DEFAULT 0,
    `is_unlocked` BOOLEAN DEFAULT FALSE,
    `unlocked_at` DATETIME DEFAULT NULL,
    `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    `updated_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX `idx_ua_user_id` (`user_id`),
    INDEX `idx_ua_achievement_id` (`achievement_id`),
    UNIQUE KEY `uk_user_achievement` (`user_id`, `achievement_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 8. OTPs Table (Email & Login OTP Storage)
CREATE TABLE IF NOT EXISTS `otps` (
    `id` VARCHAR(64) NOT NULL PRIMARY KEY,
    `email` VARCHAR(255) NOT NULL,
    `otp` VARCHAR(10) NOT NULL,
    `expires_at` DATETIME NOT NULL,
    `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX `idx_otp_email` (`email`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 9. WhatsApp Group Messages Table (Manual messages captured from Claud Task)
CREATE TABLE IF NOT EXISTS `whatsapp_group_messages` (
    `id` VARCHAR(64) NOT NULL PRIMARY KEY,
    `wa_message_id` VARCHAR(128) NOT NULL UNIQUE,
    `phone` VARCHAR(30) NOT NULL,
    `group_jid` VARCHAR(128) NOT NULL,
    `group_name` VARCHAR(255) NOT NULL,
    `sender_jid` VARCHAR(128) DEFAULT '',
    `message` TEXT NOT NULL,
    `status` VARCHAR(32) NOT NULL DEFAULT 'message not send',
    `sent_to_api_at` DATETIME DEFAULT NULL,
    `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    `updated_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX `idx_wgm_status` (`status`),
    INDEX `idx_wgm_phone_group` (`phone`, `group_name`),
    INDEX `idx_wgm_created_at` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 9. Scheduled Payment Reminders (auto WhatsApp reminders per person)
CREATE TABLE IF NOT EXISTS `payment_reminders` (
    `id` VARCHAR(64) NOT NULL PRIMARY KEY,
    `user_id` VARCHAR(64) NOT NULL,               -- owner (the person who is owed money)
    `person_name` VARCHAR(255) NOT NULL,
    `person_phone` VARCHAR(30) NOT NULL,          -- normalised phone of the person who owes
    `person_ids` TEXT,                            -- JSON array of settlement ids for this person
    `frequency` VARCHAR(10) NOT NULL DEFAULT 'weekly', -- hourly | daily | weekly | monthly
    `interval_hours` INT DEFAULT NULL,            -- hourly: every N hours
    `weekdays` VARCHAR(20) DEFAULT NULL,          -- weekly: CSV of 0-6 (0 = Sunday)
    `day_of_month` TINYINT DEFAULT NULL,          -- monthly: 1-31 (clamped to month length)
    `time_of_day` VARCHAR(5) NOT NULL DEFAULT '10:00', -- HH:MM in the owner's local time
    `tz_offset_minutes` INT NOT NULL DEFAULT 330, -- owner's UTC offset (IST = 330)
    `message` TEXT,
    `include_qr` BOOLEAN DEFAULT FALSE,
    `is_active` BOOLEAN DEFAULT TRUE,
    `next_run_at` DATETIME DEFAULT NULL,          -- UTC
    `last_run_at` DATETIME DEFAULT NULL,
    `last_status` VARCHAR(30) DEFAULT NULL,       -- sent | skipped_settled | failed
    `last_detail` TEXT,
    `send_count` INT DEFAULT 0,
    `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    `updated_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX `idx_pr_user_id` (`user_id`),
    INDEX `idx_pr_due` (`is_active`, `next_run_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 10. Settlement notes (free-text comments per person, e.g. "40rs paid")
CREATE TABLE IF NOT EXISTS `settlement_notes` (
    `id` VARCHAR(64) NOT NULL PRIMARY KEY,
    `user_id` VARCHAR(64) NOT NULL,            -- author / owner of the note
    `person_phone` VARCHAR(30) NOT NULL,       -- normalised phone of the other person
    `note` TEXT NOT NULL,
    `amount` DECIMAL(12, 2) DEFAULT NULL,      -- set when the note records a payment
    `group_member_id` VARCHAR(64) DEFAULT NULL,-- set for automatic partial-payment notes
    `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX `idx_sn_user_person` (`user_id`, `person_phone`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 11. Bank transactions (auto-detected from bank SMS, or entered manually)
CREATE TABLE IF NOT EXISTS `bank_transactions` (
    `id` VARCHAR(64) NOT NULL PRIMARY KEY,
    `user_id` VARCHAR(64) NOT NULL,
    `type` VARCHAR(10) NOT NULL,                  -- credit | debit | unknown
    `amount` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    `account_last4` VARCHAR(6) DEFAULT NULL,
    `bank_name` VARCHAR(60) DEFAULT NULL,
    `counterparty` VARCHAR(255) DEFAULT NULL,     -- payee / payer from the SMS (UPI name / VPA)
    `reference_no` VARCHAR(64) DEFAULT NULL,
    `available_balance` DECIMAL(14, 2) DEFAULT NULL,
    `txn_date` DATETIME NOT NULL,                 -- UTC
    `title` VARCHAR(255) DEFAULT NULL,
    `description` TEXT,
    `category` VARCHAR(60) DEFAULT NULL,
    `notes` TEXT,
    `status` VARCHAR(20) NOT NULL DEFAULT 'classified', -- classified | unclassified
    `source` VARCHAR(10) NOT NULL DEFAULT 'sms',  -- sms | manual
    `sms_sender` VARCHAR(40) DEFAULT NULL,
    `sms_hash` CHAR(64) DEFAULT NULL,             -- de-duplication key for SMS
    `raw_message` TEXT,                           -- only kept for SMS needing manual review
    `linked_person_name` VARCHAR(255) DEFAULT NULL,
    `linked_group_names` TEXT,
    `reviewed_as` VARCHAR(20) DEFAULT NULL,       -- NULL (pending) | personal | settlement
    `personal_expense_id` VARCHAR(64) DEFAULT NULL,
    `merged_sms` TINYINT(1) NOT NULL DEFAULT 0,      -- 1 when a twin SMS of the same transaction was merged in
    `twin_sms_hash` CHAR(64) DEFAULT NULL,         -- sms_hash of that merged twin (so rescans skip it)
    `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    `updated_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY `uk_bt_user_sms` (`user_id`, `sms_hash`),
    INDEX `idx_bt_user_date` (`user_id`, `txn_date`),
    INDEX `idx_bt_user_type` (`user_id`, `type`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 12. Credit → split-payment links (lets an unlink restore the exact previous state)
CREATE TABLE IF NOT EXISTS `bank_transaction_links` (
    `id` VARCHAR(64) NOT NULL PRIMARY KEY,
    `transaction_id` VARCHAR(64) NOT NULL,
    `user_id` VARCHAR(64) NOT NULL,
    `group_member_id` VARCHAR(64) NOT NULL,
    `amount_applied` DECIMAL(12, 2) NOT NULL,
    `prev_paid_amount` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    `prev_is_paid` BOOLEAN NOT NULL DEFAULT FALSE,
    `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX `idx_btl_txn` (`transaction_id`),
    INDEX `idx_btl_member` (`group_member_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
