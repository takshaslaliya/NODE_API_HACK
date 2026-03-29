const UserModel = require('./src/models/userModel');
const GroupModel = require('./src/models/groupModel');
const { normalizePhone } = require('./src/utils/phoneUtils');

async function cleanup() {
    try {
        console.log('🔍 Finding all registered users...');
        const users = await UserModel.findAll();
        console.log(`✅ Found ${users.length} users.`);

        let totalClaimed = 0;
        for (const user of users) {
            const mobile = user.mobile_number || user.phone_number;
            if (mobile) {
                const normalized = normalizePhone(mobile);
                const count = await GroupModel.claimMemberships(user.id || user.$id, normalized);
                if (count > 0) {
                    console.log(`🔗 Linked ${count} memberships for user: ${user.full_name} (${normalized})`);
                    totalClaimed += count;
                }
            }
        }

        console.log(`\n✨ Cleanup complete! Total memberships claimed: ${totalClaimed}`);
        process.exit(0);
    } catch (err) {
        console.error('❌ Cleanup failed:', err);
        process.exit(1);
    }
}

cleanup();
