const NotificationService = require('../services/notificationService');

/**
 * Notification Controller — API handlers for notifications
 */

// ─── ADMIN: SEND NOTIFICATION ──────────────────────────
const adminSendNotification = async (req, res) => {
    try {
        const { user_ids, title, message, scheduled_at } = req.body;
        if (!user_ids || !title || !message) {
            return res.status(400).json({ success: false, message: 'user_ids (array), title, and message are required.' });
        }
        const result = await NotificationService.sendNotification(req.user.id, { user_ids, title, message, scheduled_at });
        return res.status(201).json({ success: true, message: 'Bulk notification process completed.', data: result });
    } catch (error) {
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

// ─── ADMIN: GET ALL NOTIFICATIONS ──────────────────────
const adminGetNotifications = async (req, res) => {
    try {
        const result = await NotificationService.getAllNotifications();
        return res.status(200).json({ success: true, data: result });
    } catch (error) {
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

// ─── ADMIN: GET SPECIFIC USER NOTIFICATIONS ───────────
const adminGetUserNotifications = async (req, res) => {
    try {
        const { user_id } = req.params;
        const result = await NotificationService.getAdminUserNotifications(user_id);
        return res.status(200).json({ success: true, data: result });
    } catch (error) {
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

// ─── USER: GET MY NOTIFICATIONS ────────────────────────
const userGetNotifications = async (req, res) => {
    try {
        const result = await NotificationService.getUserNotifications(req.user.id);
        return res.status(200).json({ success: true, data: result });
    } catch (error) {
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

// ─── USER: MARK AS READ ────────────────────────────────
const userMarkAsRead = async (req, res) => {
    try {
        const { id } = req.params;
        const result = await NotificationService.markAsRead(req.user.id, id);
        return res.status(200).json({ success: true, message: 'Notification marked as read.', data: result });
    } catch (error) {
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

module.exports = {
    adminSendNotification,
    adminGetNotifications,
    adminGetUserNotifications,
    userGetNotifications,
    userMarkAsRead
};
