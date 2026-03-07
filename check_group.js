const { databases, DATABASE_ID, GROUPS_COLLECTION_ID } = require('./src/config/appwrite');

async function check() {
    try {
        const groupId = '69a6eab3000adf9381f5';
        console.log(`Checking Group ${groupId}...`);
        try {
            const group = await databases.getDocument(DATABASE_ID, GROUPS_COLLECTION_ID, groupId);
            console.log('Group found:', JSON.stringify(group, null, 2));
        } catch (e) {
            console.log('Group not found or error:', e.message);
        }
    } catch (error) {
        console.error('Check failed:', error);
    }
}

check();
