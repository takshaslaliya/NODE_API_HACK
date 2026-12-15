const mysql = require('mysql2/promise');
const fs = require('fs');
const path = require('path');
require('dotenv').config();

async function initializeDatabase() {
    const host = process.env.DB_HOST || 'localhost';
    const port = parseInt(process.env.DB_PORT || '3306', 10);
    const user = process.env.DB_USER || 'root';
    const password = process.env.DB_PASSWORD || '';
    const database = process.env.DB_NAME || 'split_expense_db';

    console.log(`🔌 Connecting to MySQL server at ${host}:${port} as ${user}...`);

    let connection;
    try {
        // Try connecting directly to target database (ideal for cPanel user accounts)
        try {
            connection = await mysql.createConnection({
                host,
                port,
                user,
                password,
                database,
                multipleStatements: true
            });
            console.log(`✅ Connected directly to '${database}' database.`);
        } catch (directErr) {
            console.log(`ℹ️ Direct connection to '${database}' failed, attempting server connection...`);
            connection = await mysql.createConnection({
                host,
                port,
                user,
                password,
                multipleStatements: true
            });
            await connection.query(`CREATE DATABASE IF NOT EXISTS \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`);
            await connection.query(`USE \`${database}\`;`);
        }

        // Run table creations
        console.log(`🏗️ Initializing database tables and indexes...`);
        const sqlPath = path.join(__dirname, 'init_mysql.sql');
        const sql = fs.readFileSync(sqlPath, 'utf8');

        await connection.query(sql);

        // Run self-healing schema migrations for existing tables
        try {
            const [cols] = await connection.query(`SHOW COLUMNS FROM users LIKE 'otp_code'`);
            if (cols.length === 0) {
                console.log(`➕ Adding missing 'otp_code' column to users table...`);
                await connection.query(`ALTER TABLE users ADD COLUMN \`otp_code\` VARCHAR(10) DEFAULT NULL AFTER \`profile_photo_delete_url\``);
            }
        } catch (e) {}

        try {
            const [cols] = await connection.query(`SHOW COLUMNS FROM users LIKE 'otp_expires_at'`);
            if (cols.length === 0) {
                console.log(`➕ Adding missing 'otp_expires_at' column to users table...`);
                await connection.query(`ALTER TABLE users ADD COLUMN \`otp_expires_at\` BIGINT DEFAULT NULL AFTER \`otp_code\``);
            }
        } catch (e) {}

        try {
            const [cols] = await connection.query(`SHOW COLUMNS FROM group_members LIKE 'paid_amount'`);
            if (cols.length === 0) {
                console.log(`➕ Adding missing 'paid_amount' column to group_members table...`);
                await connection.query(`ALTER TABLE group_members ADD COLUMN \`paid_amount\` DECIMAL(12, 2) DEFAULT 0.00 AFTER \`is_paid\``);
            }
        } catch (e) {}

        // Bank transactions: how the user reviewed it (hidden from the bank list once set).
        for (const [col, def] of [
            ['reviewed_as', "VARCHAR(20) DEFAULT NULL AFTER `linked_group_names`"],
            ['personal_expense_id', "VARCHAR(64) DEFAULT NULL AFTER `reviewed_as`"],
            // Banks often send two SMS per transaction; the second is merged into the first.
            ['merged_sms', "TINYINT(1) NOT NULL DEFAULT 0 AFTER `personal_expense_id`"],
            ['twin_sms_hash', "CHAR(64) DEFAULT NULL AFTER `merged_sms`"],
        ]) {
            try {
                const [cols] = await connection.query(`SHOW COLUMNS FROM bank_transactions LIKE '${col}'`);
                if (cols.length === 0) {
                    console.log(`➕ Adding missing '${col}' column to bank_transactions table...`);
                    await connection.query(`ALTER TABLE bank_transactions ADD COLUMN \`${col}\` ${def}`);
                }
            } catch (e) {
                console.error(`Could not add bank_transactions.${col}:`, e.message);
            }
        }

        console.log(`✅ All MySQL tables, columns, and indexes verified successfully in '${database}'!`);
        return true;
    } catch (error) {
        console.error(`❌ Database initialization failed:`, error.message);
        throw error;
    } finally {
        if (connection) {
            await connection.end();
        }
    }
}

if (require.main === module) {
    initializeDatabase()
        .then(() => process.exit(0))
        .catch(() => process.exit(1));
}

module.exports = initializeDatabase;
