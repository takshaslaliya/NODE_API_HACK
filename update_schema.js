const { databases, DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID } = require('./src/config/appwrite');

async function updateSchema() {
    try {
        console.log('Adding upi_id to GROUP_MEMBERS collection...');
        await databases.createStringAttribute(DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID, 'upi_id', 255, false, '');
        console.log('Successfully added upi_id attribute.');
    } catch (e) {
        if (e.code === 409) {
            console.log('Attribute upi_id already exists.');
        } else {
            console.error('Error adding attribute:', e);
        }
    }
}

updateSchema();
