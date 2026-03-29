const UserModel = require('./src/models/userModel');
const GroupModel = require('./src/models/groupModel');
const { normalizePhone } = require('./src/utils/phoneUtils');

async function repair() {
    try {
        console.log('🔍 Starting deep repair of all memberships...');
        const users = await UserModel.findAll();
        console.log(`✅ Found ${users.length} registered users.`);

        for (const user of users) {
            const mobile = user.mobile_number || user.phone_number;
            if (mobile) {
                const normalized = normalizePhone(mobile);
                const count = await GroupModel.claimMemberships(user.id || user.$id, normalized);
                if (count > 0) {
                    console.log(`🔗 Successfully repaired ${count} group links for ${user.full_name} (${normalized})`);
                }
            }
        }
        console.log('✨ Repair process complete!');
        process.exit(0);
    } catch (e) {
        console.error('❌ Repair failed:', e);
        process.exit(1);
    }
}
repair();
