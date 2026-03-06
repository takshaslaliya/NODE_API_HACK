const { databases, DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID } = require('./src/config/appwrite');

async function updateSchema() {
    try {
        console.log('Adding directed debt attributes to GROUP_MEMBERS collection...');

        const attributes = [
            { method: 'createStringAttribute', args: [DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID, 'to_user_id', 255, false] },
            { method: 'createStringAttribute', args: [DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID, 'to_name', 255, false] },
            { method: 'createStringAttribute', args: [DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID, 'to_phone_number', 255, false] },
            { method: 'createStringAttribute', args: [DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID, 'to_upi_id', 255, false] },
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

        console.log('\n⏳ Waiting 5 seconds for attributes to be provisioned...');
        await new Promise(r => setTimeout(r, 5000));

        console.log('Successfully updated GROUP_MEMBERS schema.');
    } catch (e) {
        console.error('Error:', e.message);
    }
}

updateSchema();
