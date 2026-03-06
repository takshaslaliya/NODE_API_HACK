const { databases, DATABASE_ID, ID } = require('./src/config/appwrite');

async function updateSchema() {
    try {
        console.log('Creating Notifications collection in Appwrite...');

        // Let's create the collection. 
        // Note: The collection ID will be exactly "Notifications" for simplicity.
        const NOTIFICATIONS_COLLECTION_ID = 'Notifications';

        try {
            await databases.createCollection(DATABASE_ID, NOTIFICATIONS_COLLECTION_ID, 'Notifications', []);
            console.log('✅ Notifications collection created');
        } catch (e) {
            if (e.code === 409) console.log('✅ Notifications collection already exists');
            else throw e;
        }

        console.log('Creating attributes...');
        const attributes = [
            { method: 'createStringAttribute', args: [DATABASE_ID, NOTIFICATIONS_COLLECTION_ID, 'user_id', 255, true] },
            { method: 'createStringAttribute', args: [DATABASE_ID, NOTIFICATIONS_COLLECTION_ID, 'title', 255, true] },
            { method: 'createStringAttribute', args: [DATABASE_ID, NOTIFICATIONS_COLLECTION_ID, 'message', 1000, true] },
            { method: 'createBooleanAttribute', args: [DATABASE_ID, NOTIFICATIONS_COLLECTION_ID, 'is_read', false, false] },
        ];

        for (const attr of attributes) {
            try {
                await databases[attr.method](...attr.args);
                console.log(`  ✅ ${attr.args[2]}`);
            } catch (e) {
                if (e.code === 409) console.log(`  ✅ ${attr.args[2]} (already exists)`);
                else console.log(`  ❌ ${attr.args[2]}: ${e.message}`);
            }
        }

        console.log('\n⏳ Waiting 5 seconds for attributes to be provisioned before creating index...');
        await new Promise(r => setTimeout(r, 5000));

        console.log('Creating indexes...');
        try {
            await databases.createIndex(DATABASE_ID, NOTIFICATIONS_COLLECTION_ID, 'user_id_index', 'key', ['user_id']);
            console.log(`  ✅ user_id_index`);
        } catch (e) {
            if (e.code === 409) console.log(`  ✅ user_id_index (already exists)`);
            else console.log(`  ❌ user_id_index: ${e.message}`);
        }

        console.log('Successfully setup Notifications schema.');
    } catch (e) {
        console.error('Error:', e.message);
    }
}

updateSchema();
