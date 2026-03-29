const { LocalDb, Query, ID } = require('../utils/localDb');

const databases = LocalDb;

const DATABASE_ID = '69aa773c002dd018deb4';
const USERS_COLLECTION_ID = 'Users';
const GROUPS_COLLECTION_ID = 'groups';
const GROUP_MEMBERS_COLLECTION_ID = 'group_members';
const ACHIEVEMENTS_COLLECTION_ID = 'achievements';
const USER_ACHIEVEMENTS_COLLECTION_ID = 'user_achievements';
const NOTIFICATIONS_COLLECTION_ID = 'Notifications';
const PERSONAL_EXPENSES_COLLECTION_ID = 'personal_expenses';

module.exports = {
    databases, DATABASE_ID, USERS_COLLECTION_ID,
    GROUPS_COLLECTION_ID, GROUP_MEMBERS_COLLECTION_ID,
    ACHIEVEMENTS_COLLECTION_ID, USER_ACHIEVEMENTS_COLLECTION_ID,
    NOTIFICATIONS_COLLECTION_ID, PERSONAL_EXPENSES_COLLECTION_ID, Query, ID
};
