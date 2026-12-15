const fs = require('fs');
const path = require('path');
const { getPool, query } = require('../config/db');
const initializeDatabase = require('./init_mysql');

const DB_DIR = path.join(__dirname, '../../database');

function loadJsonFile(filename) {
    const filePath = path.join(DB_DIR, filename);
    if (!fs.existsSync(filePath)) {
        return [];
    }
    try {
        const raw = fs.readFileSync(filePath, 'utf8');
        return JSON.parse(raw || '[]');
    } catch (e) {
        console.error(`Failed to parse ${filename}:`, e.message);
        return [];
    }
}

async function migrateData() {
    console.log('🔄 Starting Data Migration from JSON files to MySQL...');

    // Ensure database and tables exist
    await initializeDatabase();

    const pool = getPool();

    // 1. Migrate Users
    const users = loadJsonFile('User.json');
    console.log(`👤 Migrating ${users.length} users...`);
    for (const u of users) {
        const id = u.$id || u.id;
        const emailVerified = u.email_verified === true || u.email_verified === 'true' ? 1 : 0;
        const createdAt = u.$createdAt ? new Date(u.$createdAt) : new Date();

        await pool.query(
            `INSERT INTO users (id, username, full_name, email, mobile_number, password, upi_id, email_verified, role, profile_photo_url, profile_photo_delete_url, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
             username = VALUES(username),
             full_name = VALUES(full_name),
             mobile_number = VALUES(mobile_number),
             password = VALUES(password),
             upi_id = VALUES(upi_id),
             email_verified = VALUES(email_verified),
             role = VALUES(role),
             profile_photo_url = VALUES(profile_photo_url),
             profile_photo_delete_url = VALUES(profile_photo_delete_url)`,
            [
                id,
                u.username,
                u.full_name || u.username,
                (u.email || '').toLowerCase(),
                u.mobile_number || '',
                u.password,
                u.upi_id || '',
                emailVerified,
                u.role || 'user',
                u.profile_photo_url || '',
                u.profile_photo_delete_url || '',
                createdAt
            ]
        );
    }

    // 2. Migrate Groups
    const groups = loadJsonFile('group.json');
    console.log(`👥 Migrating ${groups.length} groups...`);
    for (const g of groups) {
        const id = g.$id || g.id;
        const createdAt = g.$createdAt ? new Date(g.$createdAt) : new Date();
        const excludeFromStats = g.exclude_from_stats === true || g.exclude_from_stats === 'true' ? 1 : 0;

        await pool.query(
            `INSERT INTO groups (id, name, created_by, description, parent_id, total_expense, group_photo_url, group_photo_delete_url, exclude_from_stats, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
             name = VALUES(name),
             description = VALUES(description),
             parent_id = VALUES(parent_id),
             total_expense = VALUES(total_expense),
             group_photo_url = VALUES(group_photo_url),
             group_photo_delete_url = VALUES(group_photo_delete_url),
             exclude_from_stats = VALUES(exclude_from_stats)`,
            [
                id,
                g.name,
                g.created_by,
                g.description || '',
                g.parent_id || null,
                parseFloat(g.total_expense) || 0,
                g.group_photo_url || '',
                g.group_photo_delete_url || '',
                excludeFromStats,
                createdAt
            ]
        );
    }

    // 3. Migrate Group Members
    const members = loadJsonFile('Grroup_member.json');
    console.log(`🤝 Migrating ${members.length} group members...`);
    for (const m of members) {
        const id = m.$id || m.id;
        const isRegistered = m.is_registered === true || m.is_registered === 'true' ? 1 : 0;
        const isPaid = m.is_paid === true || m.is_paid === 'true' ? 1 : 0;
        const createdAt = m.$createdAt ? new Date(m.$createdAt) : new Date();

        await pool.query(
            `INSERT INTO group_members (id, group_id, user_id, added_by, name, phone_number, is_registered, expense_amount, is_paid, upi_id, to_user_id, to_name, to_phone_number, to_upi_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
             name = VALUES(name),
             phone_number = VALUES(phone_number),
             is_registered = VALUES(is_registered),
             expense_amount = VALUES(expense_amount),
             is_paid = VALUES(is_paid),
             upi_id = VALUES(upi_id),
             to_user_id = VALUES(to_user_id),
             to_name = VALUES(to_name),
             to_phone_number = VALUES(to_phone_number),
             to_upi_id = VALUES(to_upi_id)`,
            [
                id,
                m.group_id,
                m.user_id || null,
                m.added_by,
                m.name || '',
                m.phone_number || '',
                isRegistered,
                parseFloat(m.expense_amount) || 0,
                isPaid,
                m.upi_id || '',
                m.to_user_id || '',
                m.to_name || '',
                m.to_phone_number || '',
                m.to_upi_id || '',
                createdAt
            ]
        );
    }

    // 4. Migrate Personal Expenses
    const personalExpenses = loadJsonFile('personal_expenses.json');
    console.log(`💳 Migrating ${personalExpenses.length} personal expenses...`);
    for (const pe of personalExpenses) {
        const id = pe.$id || pe.id;
        const isSpent = pe.is_spent === false || pe.is_spent === 'false' ? 0 : 1;
        const isPaid = pe.is_paid === true || pe.is_paid === 'true' ? 1 : 0;
        const date = pe.date ? new Date(pe.date) : new Date();
        const createdAt = pe.$createdAt ? new Date(pe.$createdAt) : new Date();

        await pool.query(
            `INSERT INTO personal_expenses (id, user_id, name, amount, category, date, is_spent, description, is_paid, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
             name = VALUES(name),
             amount = VALUES(amount),
             category = VALUES(category),
             date = VALUES(date),
             is_spent = VALUES(is_spent),
             description = VALUES(description),
             is_paid = VALUES(is_paid)`,
            [
                id,
                pe.user_id,
                pe.name || 'Expense',
                parseFloat(pe.amount) || 0,
                pe.category || 'General',
                date,
                isSpent,
                pe.description || '',
                isPaid,
                createdAt
            ]
        );
    }

    // 5. Migrate Notifications
    const notifs = loadJsonFile('Notifications.json');
    console.log(`🔔 Migrating ${notifs.length} notifications...`);
    for (const n of notifs) {
        const id = n.$id || n.id;
        const isRead = n.is_read === true || n.is_read === 'true' ? 1 : 0;
        const scheduledAt = n.scheduled_at ? new Date(n.scheduled_at) : null;
        const createdAt = n.$createdAt ? new Date(n.$createdAt) : new Date();

        await pool.query(
            `INSERT INTO notifications (id, user_id, title, message, is_read, scheduled_at, status, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
             title = VALUES(title),
             message = VALUES(message),
             is_read = VALUES(is_read),
             scheduled_at = VALUES(scheduled_at),
             status = VALUES(status)`,
            [
                id,
                n.user_id,
                n.title,
                n.message,
                isRead,
                scheduledAt,
                n.status || 'sent',
                createdAt
            ]
        );
    }

    // 6. Migrate Achievements
    const achievements = loadJsonFile('Achievements.json');
    console.log(`🏆 Migrating ${achievements.length} achievements...`);
    for (const a of achievements) {
        const id = a.$id || a.id;
        await pool.query(
            `INSERT INTO achievements (id, title, description, type, gold_required, icon, points)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
             title = VALUES(title),
             description = VALUES(description),
             type = VALUES(type),
             gold_required = VALUES(gold_required),
             icon = VALUES(icon),
             points = VALUES(points)`,
            [
                id,
                a.title,
                a.description || '',
                a.type || 'general',
                parseInt(a.gold_required, 10) || 1,
                a.icon || '',
                parseInt(a.points, 10) || 0
            ]
        );
    }

    // 7. Migrate User Achievements
    const userAchievements = loadJsonFile('user_achievements.json');
    console.log(`🎖️ Migrating ${userAchievements.length} user achievements...`);
    for (const ua of userAchievements) {
        const id = ua.$id || ua.id;
        const isUnlocked = ua.is_unlocked === true || ua.is_unlocked === 'true' ? 1 : 0;
        const unlockedAt = ua.unlocked_at ? new Date(ua.unlocked_at) : null;

        await pool.query(
            `INSERT INTO user_achievements (id, user_id, achievement_id, current_progress, is_unlocked, unlocked_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
             current_progress = VALUES(current_progress),
             is_unlocked = VALUES(is_unlocked),
             unlocked_at = VALUES(unlocked_at)`,
            [
                id,
                ua.user_id,
                ua.achievement_id,
                parseInt(ua.current_progress, 10) || 0,
                isUnlocked,
                unlockedAt
            ]
        );
    }

    // 8. Migrate OTPs
    const otps = loadJsonFile('OTPs.json');
    console.log(`🔐 Migrating ${otps.length} OTPs...`);
    for (const o of otps) {
        const id = o.$id || o.id || Math.random().toString(36).substr(2, 9);
        const expiresAt = o.expires_at ? new Date(o.expires_at) : new Date(Date.now() + 5 * 60 * 1000);
        await pool.query(
            `INSERT INTO otps (id, email, otp, expires_at)
             VALUES (?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
             otp = VALUES(otp),
             expires_at = VALUES(expires_at)`,
            [
                id,
                (o.email || '').toLowerCase(),
                o.otp,
                expiresAt
            ]
        );
    }

    console.log('🎉 Data migration from JSON to MySQL completed successfully!');
}

if (require.main === module) {
    migrateData()
        .then(() => process.exit(0))
        .catch(err => {
            console.error('❌ Migration error:', err);
            process.exit(1);
        });
}

module.exports = migrateData;
