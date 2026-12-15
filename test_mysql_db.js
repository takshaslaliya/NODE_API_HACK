const UserModel = require('./src/models/userModel');
const GroupModel = require('./src/models/groupModel');
const PersonalExpenseModel = require('./src/models/personalExpenseModel');
const NotificationModel = require('./src/models/notificationModel');
const AchievementsService = require('./src/services/achievementsService');
const { generateOtp, storeOtp, verifyOtp } = require('./src/utils/otpStore');
const initializeDatabase = require('./src/scripts/init_mysql');
const { query } = require('./src/config/db');

async function runTests() {
    console.log('🧪 ===========================================');
    console.log('🧪 Starting SplitEase MySQL Comprehensive Tests');
    console.log('🧪 ===========================================\n');

    let passed = 0;
    let failed = 0;

    function assert(condition, message) {
        if (condition) {
            console.log(`  ✅ [PASS] ${message}`);
            passed++;
        } else {
            console.error(`  ❌ [FAIL] ${message}`);
            failed++;
        }
    }

    try {
        // Test 1: Initialize Database & Tables
        console.log('1️⃣ Testing Database & Schema Initialization...');
        await initializeDatabase();
        assert(true, 'Schema and tables verified/created');

        // Test 2: User Model CRUD
        console.log('\n2️⃣ Testing UserModel...');
        const testUserEmail = `test_${Date.now()}@example.com`;
        const testPhone = '919876543210';
        const user = await UserModel.create({
            username: `testuser_${Date.now()}`,
            full_name: 'Test Runner',
            email: testUserEmail,
            mobile_number: testPhone,
            password: 'hashed_password_123',
            email_verified: true,
            role: 'user'
        });
        assert(user && user.id, `User created with ID: ${user ? user.id : 'N/A'}`);

        const foundByEmail = await UserModel.findByEmail(testUserEmail);
        assert(foundByEmail && foundByEmail.email === testUserEmail, 'findByEmail works');

        const foundByPhone = await UserModel.findByMobileNumber('9876543210'); // test variation without 91
        assert(foundByPhone && foundByPhone.id === user.id, 'findByMobileNumber with variation works');

        const updatedUser = await UserModel.updateById(user.id, { upi_id: 'test@upi' });
        assert(updatedUser.upi_id === 'test@upi', 'updateById works');

        // Test 3: Group & Group Members Model
        console.log('\n3️⃣ Testing GroupModel & Members...');
        const group = await GroupModel.create({
            name: 'Goa Trip 2026',
            created_by: user.id,
            description: 'Weekend trip expenses',
            total_expense: 5000.00
        });
        assert(group && group.name === 'Goa Trip 2026', `Group created with ID: ${group.id}`);

        const member1 = await GroupModel.addMember({
            group_id: group.id,
            user_id: user.id,
            added_by: user.id,
            name: 'Test Runner',
            phone_number: testPhone,
            is_registered: true,
            expense_amount: 2500,
            is_paid: true
        });
        assert(member1 && member1.name === 'Test Runner', 'addMember (Payer) works');

        const member2 = await GroupModel.addMember({
            group_id: group.id,
            user_id: null,
            added_by: user.id,
            name: 'Friend John',
            phone_number: '919111222333',
            is_registered: false,
            expense_amount: 2500,
            is_paid: false,
            to_user_id: user.id,
            to_name: 'Test Runner',
            to_phone_number: testPhone
        });
        assert(member2 && member2.name === 'Friend John', 'addMember (Ower) works');

        const membersList = await GroupModel.getMembers(group.id);
        assert(membersList.length === 2, `getMembers returned ${membersList.length} members`);

        const userGroups = await GroupModel.getGroupsByUser(user.id, testPhone);
        assert(userGroups.includes(group.id), 'getGroupsByUser returns the group ID');

        const memberDocs = await GroupModel.getMemberDocsByUser(user.id, testPhone);
        assert(memberDocs.length >= 2, `getMemberDocsByUser returned ${memberDocs.length} transactions`);

        // Test 4: Personal Expense Model
        console.log('\n4️⃣ Testing PersonalExpenseModel...');
        const personalExp = await PersonalExpenseModel.create({
            user_id: user.id,
            name: 'Coffee & Snacks',
            amount: 150.50,
            category: 'Food',
            is_spent: true
        });
        assert(personalExp && personalExp.amount === 150.50, 'Personal expense created');

        const myExpenses = await PersonalExpenseModel.findByUser(user.id);
        assert(myExpenses.length > 0 && myExpenses[0].name === 'Coffee & Snacks', 'findByUser returns personal expenses');

        await PersonalExpenseModel.delete(personalExp.id);
        const afterDelete = await PersonalExpenseModel.findById(personalExp.id);
        assert(afterDelete === null, 'Personal expense deleted successfully');

        // Test 5: Notification Model
        console.log('\n5️⃣ Testing NotificationModel...');
        const notif = await NotificationModel.create({
            user_id: user.id,
            title: 'Welcome to SplitEase',
            message: 'Your account is ready!',
            status: 'sent'
        });
        assert(notif && notif.title === 'Welcome to SplitEase', 'Notification created');

        const userNotifs = await NotificationModel.findByUser(user.id);
        assert(userNotifs.length > 0, 'findByUser returns notifications');

        const unreadCount = await NotificationModel.countUnreadByUser(user.id);
        assert(unreadCount >= 1, `countUnreadByUser is ${unreadCount}`);

        await NotificationModel.markAsRead(notif.id);
        const unreadAfter = await NotificationModel.countUnreadByUser(user.id);
        assert(unreadAfter === unreadCount - 1, 'markAsRead decrements unread count');

        // Test 6: OTP Store
        console.log('\n6️⃣ Testing OTPStore...');
        const testOtp = generateOtp();
        assert(testOtp.length === 6, `Generated 6-digit OTP: ${testOtp}`);

        await storeOtp(testUserEmail, testOtp);
        const isWrongValid = await verifyOtp(testUserEmail, '000000');
        assert(isWrongValid === false, 'Wrong OTP rejected');

        const isCorrectValid = await verifyOtp(testUserEmail, testOtp);
        assert(isCorrectValid === true, 'Correct OTP accepted & consumed');

        const isReplayValid = await verifyOtp(testUserEmail, testOtp);
        assert(isReplayValid === false, 'Consumed OTP cannot be replayed');

        // Clean up test data
        console.log('\n🧹 Cleaning up test artifacts...');
        await GroupModel.deleteById(group.id);
        await UserModel.deleteById(user.id);
        await query('DELETE FROM notifications WHERE id = ?', [notif.id]);
        assert(true, 'Test records cleaned up successfully');

    } catch (err) {
        console.error('💥 Test execution error:', err);
        failed++;
    }

    console.log('\n📊 ===========================================');
    console.log(`📊 Results: ${passed} PASSED, ${failed} FAILED`);
    console.log('📊 ===========================================\n');

    process.exit(failed > 0 ? 1 : 0);
}

runTests();
