// Appwrite compatibility wrapper pointing to MySQL models & connection
const { query, getPool } = require('./db');

module.exports = {
    DATABASE_ID: process.env.DB_NAME || 'split_expense_db',
    USERS_COLLECTION_ID: 'users',
    GROUPS_COLLECTION_ID: 'groups',
    GROUP_MEMBERS_COLLECTION_ID: 'group_members',
    ACHIEVEMENTS_COLLECTION_ID: 'achievements',
    USER_ACHIEVEMENTS_COLLECTION_ID: 'user_achievements',
    NOTIFICATIONS_COLLECTION_ID: 'notifications',
    PERSONAL_EXPENSES_COLLECTION_ID: 'personal_expenses'
};
