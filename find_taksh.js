const { databases, DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID, Query } = require('./src/config/appwrite');

async function search() {
    try {
        console.log('Searching for taksh Asalaliya...');
        const result = await databases.listDocuments(DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID, [
            Query.or([
                Query.equal('name', 'taksh Asalaliya'),
                Query.equal('to_name', 'taksh Asalaliya'),
                Query.equal('phone_number', '9773134116'),
                Query.equal('to_phone_number', '9773134116'),
                Query.equal('phone_number', '919773134116'),
                Query.equal('to_phone_number', '919773134116')
            ])
        ]);

        console.log(`Found ${result.documents.length} records:`);
        result.documents.forEach(doc => {
            console.log(JSON.stringify({
                id: doc.$id,
                group_id: doc.group_id,
                user_id: doc.user_id,
                name: doc.name,
                phone: doc.phone_number,
                to_user_id: doc.to_user_id,
                to_name: doc.to_name,
                to_phone: doc.to_phone_number,
                amount: doc.expense_amount,
                added_by: doc.added_by,
                is_paid: doc.is_paid
            }, null, 2));
        });
    } catch (error) {
        console.error('Search failed:', error);
    }
}

search();
