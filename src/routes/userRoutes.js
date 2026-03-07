const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth');
const { getProfile, getDashboard, updateProfile, changePassword, checkStatus, getMemberName } = require('../controllers/userController');
const { userGetNotifications, userMarkAsRead } = require('../controllers/notificationController');

// POST /api/user/check-status
// Note: This endpoint is public (does not require auth) to allow checking before login/signup
router.post('/check-status', checkStatus);

// All user routes below require authentication
router.use(authMiddleware);

const multer = require('multer');
const upload = multer({ storage: multer.memoryStorage() });

// GET /api/user/profile
router.get('/profile', getProfile);

// GET /api/user/dashboard
router.get('/dashboard', getDashboard);

// PUT /api/user/profile
router.put('/profile', upload.single('photo'), updateProfile);

// PUT /api/user/change-password
router.put('/change-password', changePassword);

// POST /api/user/member-name
router.post('/member-name', getMemberName);

// ─── NOTIFICATIONS ──────────────────────────────────────
// GET /api/user/notifications — Get my notifications
router.get('/notifications', userGetNotifications);

// PUT /api/user/notifications/:id/read — Mark notification as read
router.put('/notifications/:id/read', userMarkAsRead);

module.exports = router;
