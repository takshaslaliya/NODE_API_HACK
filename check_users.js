const { databases, DATABASE_ID, USERS_COLLECTION_ID, GROUP_MEMBERS_COLLECTION_ID, Query } = require('./src/config/appwrite');

async function check() {
    try {
        console.log('Checking User 69a4006f0020a2750810...');
        try {
            const user = await databases.getDocument(DATABASE_ID, USERS_COLLECTION_ID, '69a4006f0020a2750810');
            console.log('User 69a4006f0020a2750810 name:', user.full_name, 'phone:', user.mobile_number);
        } catch (e) {
            console.log('User 69a4006f0020a2750810 not found in Users collection');
        }

        console.log('\nChecking Group Member 69a6eab30029a79b0251...');
        const member = await databases.getDocument(DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID, '69a6eab30029a79b0251');
        console.log('Member data:', JSON.stringify(member, null, 2));

        console.log('\nChecking for other records where this user is Creditor (added_by or to_user_id)...');
        const creditorRecords = await databases.listDocuments(DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID, [
            Query.or([
                Query.equal('added_by', '69a4006f0020a2750810'),
                Query.equal('to_user_id', '69a4006f0020a2750810')
            ])
        ]);
        console.log(`Found ${creditorRecords.documents.length} records where 69a4006f0020a2750810 is creditor.`);

    } catch (error) {
        console.error('Check failed:', error);
    }
}

check();
