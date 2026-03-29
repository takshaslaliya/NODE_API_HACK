const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth');
const roleMiddleware = require('../middleware/role');
const { ROLES } = require('../config/constants');
const {
    getAllUsers,
    getActiveWhatsAppSessions,
    getUserById,
    updateUserRole,
    updateUser,
    deleteUser,
    resetUserPassword,
    getStats
} = require('../controllers/adminController');
const { adminSendNotification, adminGetNotifications, adminGetUserNotifications } = require('../controllers/notificationController');

// All admin routes require authentication + admin role
router.use(authMiddleware);
router.use(roleMiddleware(ROLES.ADMIN));

// GET /api/admin/users
router.get('/users', getAllUsers);

// GET /api/admin/whatsapp-sessions
router.get('/whatsapp-sessions', getActiveWhatsAppSessions);

// GET /api/admin/stats
router.get('/stats', getStats);

// GET /api/admin/users/:id
router.get('/users/:id', getUserById);

// PUT /api/admin/users/:id
router.put('/users/:id', updateUser);

// PUT /api/admin/users/:id/role
router.put('/users/:id/role', updateUserRole);

// PUT /api/admin/users/:id/reset-password
router.put('/users/:id/reset-password', resetUserPassword);

// DELETE /api/admin/users/:id
router.delete('/users/:id', deleteUser);

// ─── NOTIFICATIONS ──────────────────────────────────────
// POST /api/admin/notifications — Send notification
router.post('/notifications', adminSendNotification);

// GET /api/admin/notifications — Get all notifications (track read status)
router.get('/notifications', adminGetNotifications);

// GET /api/admin/notifications/user/:user_id — Get notifications for a specific user
router.get('/notifications/user/:user_id', adminGetUserNotifications);

module.exports = router;
