const fs = require('fs');
const path = require('path');
const { query } = require('../config/db');

const DB_DIR = path.join(__dirname, '../../database');

const filesToClear = [
    'User.json',
    'group.json',
    'Grroup_member.json',
    'personal_expenses.json',
    'Notifications.json',
    'Achievements.json',
    'user_achievements.json',
    'OTPs.json'
];

async function clearAllData() {
    console.log('🧹 Clearing all JSON database files...');
    if (!fs.existsSync(DB_DIR)) {
        fs.mkdirSync(DB_DIR, { recursive: true });
    }

    for (const file of filesToClear) {
        const filePath = path.join(DB_DIR, file);
        fs.writeFileSync(filePath, '[]\n', 'utf8');
        console.log(`  🗑️ Cleared: database/${file}`);
    }

    // Clear remote dump files if present in root
    const rootFiles = ['remote_Grroup_member.json', 'remote_User.json', 'remote_group.json'];
    for (const f of rootFiles) {
        const p = path.join(__dirname, '../../', f);
        if (fs.existsSync(p)) {
            fs.unlinkSync(p);
            console.log(`  🗑️ Removed: ${f}`);
        }
    }

    // Clear wa_sessions if present
    const waDir = path.join(__dirname, '../../wa_sessions');
    if (fs.existsSync(waDir)) {
        fs.rmSync(waDir, { recursive: true, force: true });
        console.log(`  🗑️ Removed: wa_sessions`);
    }

    // Clear MySQL tables if database is connected
    try {
        console.log('🧹 Clearing all MySQL tables...');
        await query('SET FOREIGN_KEY_CHECKS = 0');
        await query('TRUNCATE TABLE users').catch(() => {});
        await query('TRUNCATE TABLE `groups`').catch(() => {});
        await query('TRUNCATE TABLE group_members').catch(() => {});
        await query('TRUNCATE TABLE personal_expenses').catch(() => {});
        await query('TRUNCATE TABLE notifications').catch(() => {});
        await query('TRUNCATE TABLE achievements').catch(() => {});
        await query('TRUNCATE TABLE user_achievements').catch(() => {});
        await query('TRUNCATE TABLE otps').catch(() => {});
        await query('SET FOREIGN_KEY_CHECKS = 1');
        console.log('  ✅ MySQL tables truncated successfully.');
    } catch (err) {
        console.log('  ℹ️ MySQL tables not accessible or already empty:', err.message);
    }

    console.log('\n✨ All data successfully wiped! Fresh database ready.');
}

if (require.main === module) {
    clearAllData()
        .then(() => process.exit(0))
        .catch(err => {
            console.error('Error clearing data:', err);
            process.exit(1);
        });
}

module.exports = clearAllData;
