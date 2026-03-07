const { databases, DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID } = require('./src/config/appwrite');

async function remove() {
    try {
        const docId = '69ab57ff002e36b7af2c';
        console.log(`Removing duplicate record ${docId}...`);
        await databases.deleteDocument(DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID, docId);
        console.log('Record removed successfully.');
    } catch (error) {
        console.error('Removal failed:', error.message);
    }
}

remove();
