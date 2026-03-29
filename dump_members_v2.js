const { databases, DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID, Query } = require('./src/config/appwrite');

async function dump() {
    try {
        console.log(`Checking ${DATABASE_ID} / ${GROUP_MEMBERS_COLLECTION_ID}`);
        const result = await databases.listDocuments(DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID, [
            Query.limit(10),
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
