const { databases, DATABASE_ID, USERS_COLLECTION_ID, Query } = require('./src/config/appwrite');

async function search() {
    try {
        console.log('Searching for users named taksh...');
        const result = await databases.listDocuments(DATABASE_ID, USERS_COLLECTION_ID, [
            Query.contains('full_name', 'taksh')
        ]);

        console.log(`Found ${result.documents.length} users:`);
        result.documents.forEach(doc => {
            console.log(JSON.stringify({
                id: doc.$id,
                name: doc.full_name,
                phone: doc.mobile_number,
                email: doc.email
            }, null, 2));
        });
    } catch (error) {
        console.error('Search failed:', error);
    }
}

search();
