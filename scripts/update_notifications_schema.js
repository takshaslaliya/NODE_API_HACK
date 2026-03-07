const { databases, DATABASE_ID, NOTIFICATIONS_COLLECTION_ID } = require('../src/config/appwrite');

async function updateNotificationsSchema() {
    console.log('🚀 Updating Notifications collection schema...');

    const attributes = [
        { key: 'status', type: 'string', size: 20, required: false, default: 'sent' },
        { key: 'scheduled_at', type: 'datetime', required: false }
    ];

    for (const attr of attributes) {
        try {
            if (attr.type === 'string') {
                await databases.createStringAttribute(DATABASE_ID, NOTIFICATIONS_COLLECTION_ID, attr.key, attr.size, attr.required, attr.default);
            } else if (attr.type === 'datetime') {
                await databases.createDatetimeAttribute(DATABASE_ID, NOTIFICATIONS_COLLECTION_ID, attr.key, attr.required);
            }
            console.log(`✅ Attribute "${attr.key}" created.`);
        } catch (e) {
            if (e.message.includes('already exists')) {
                console.log(`ℹ️ Attribute "${attr.key}" already exists.`);
            } else {
                console.error(`❌ Error creating attribute "${attr.key}":`, e.message);
            }
        }
    }

    console.log('🚀 Creating index for status...');
    try {
        await databases.createIndex(DATABASE_ID, NOTIFICATIONS_COLLECTION_ID, 'index_status', 'key', ['status']);
        console.log('✅ Index "index_status" created.');
    } catch (e) {
        if (e.message.includes('already exists')) {
            console.log('ℹ️ Index "index_status" already exists.');
        } else {
            console.error('❌ Error creating index:', e.message);
        }
    }

    console.log('✨ Notifications schema update complete.');
}

updateNotificationsSchema().catch(console.error);
