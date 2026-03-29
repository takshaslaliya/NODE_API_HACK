const { databases } = require('./src/config/appwrite');
const { Query } = require('node-appwrite');
const DATABASE_ID = '6745970c0029b3524b02';
const COLLECTION_ID = '675549be0004ffefc38f'; // Group Members

async function dump() {
    try {
        const result = await databases.listDocuments(DATABASE_ID, COLLECTION_ID, [
            Query.limit(20),
            Query.orderDesc('$createdAt')
        ]);
        console.log(JSON.stringify(result.documents, null, 2));
        process.exit(0);
    } catch (e) {
        console.error(e);
        process.exit(1);
    }
}
dump();
