const fs = require('fs');
const AdminService = require('./src/services/adminService');

async function reset() {
    try {
        const userId = '69a40e8c0039d8fb9f0b'; // tasalaliya@gmail.com
        const pass = 'Taksh@2026';
        await AdminService.resetUserPassword(userId, pass);
        await AdminService.updateUserRole(userId, 'admin'); // Ensure admin role
        const msg = `✅ Password reset for ${userId} and role updated to admin.`;
        console.log(msg);
        fs.writeFileSync('reset_log.txt', msg);
    } catch (e) {
        console.error('Reset failed:', e.message);
        fs.writeFileSync('reset_log.txt', 'FAILED: ' + e.message);
    }
}

reset();
