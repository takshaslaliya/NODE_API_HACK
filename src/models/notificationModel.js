const { query } = require('../config/db');
const crypto = require('crypto');

function generateId() {
    return crypto.randomBytes(8).toString('hex');
}

/**
 * Notification Model — MySQL database operations
 */
const NotificationModel = {
    _formatNotification: (row) => {
        if (!row) return null;
        return {
            id: row.id,
            $id: row.id,
            user_id: row.user_id,
            title: row.title,
            message: row.message,
            is_read: Boolean(row.is_read),
            scheduled_at: row.scheduled_at ? new Date(row.scheduled_at).toISOString() : null,
            status: row.status || 'sent',
            created_at: row.created_at,
            $createdAt: row.created_at
        };
    },

    /**
     * Create a new notification
     */
    create: async (data) => {
        const id = data.id || generateId();
        const isRead = data.is_read === true ? 1 : 0;
        const scheduledAt = data.scheduled_at ? new Date(data.scheduled_at) : null;
        const status = data.status || 'sent';

        await query(
            `INSERT INTO notifications (id, user_id, title, message, is_read, scheduled_at, status)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
                id,
                data.user_id,
                data.title,
                data.message,
                isRead,
                scheduledAt,
                status
            ]
        );

        return await NotificationModel.findById(id);
    },

    /**
     * Get all notifications (admin)
     */
    findAll: async () => {
        const rows = await query('SELECT * FROM notifications ORDER BY created_at DESC');
        return rows.map(NotificationModel._formatNotification);
    },

    /**
     * Get notifications for a specific user
     */
    findByUser: async (userId) => {
        const rows = await query(
            "SELECT * FROM notifications WHERE user_id = ? AND status = 'sent' ORDER BY created_at DESC",
            [userId]
        );
        return rows.map(NotificationModel._formatNotification);
    },

    /**
     * Mark notification as read
     */
    markAsRead: async (id) => {
        await query('UPDATE notifications SET is_read = 1 WHERE id = ?', [id]);
        return { id, is_read: true };
    },

    /**
     * Find notification by ID
     */
    findById: async (id) => {
        const rows = await query('SELECT * FROM notifications WHERE id = ? LIMIT 1', [id]);
        return rows.length > 0 ? NotificationModel._formatNotification(rows[0]) : null;
    },

    /**
     * Find pending notifications scheduled for now or earlier
     */
    findPendingScheduled: async () => {
        const now = new Date();
        const rows = await query(
            "SELECT * FROM notifications WHERE status = 'pending' AND scheduled_at <= ? LIMIT 100",
            [now]
        );
        return rows.map(NotificationModel._formatNotification);
    },

    /**
     * Update notification status
     */
    updateStatus: async (id, status) => {
        await query('UPDATE notifications SET status = ? WHERE id = ?', [status, id]);
        return true;
    },

    /**
     * Count unread notifications for a user
     */
    countUnreadByUser: async (userId) => {
        const rows = await query(
            "SELECT COUNT(*) as total FROM notifications WHERE user_id = ? AND is_read = 0 AND status = 'sent'",
            [userId]
        );
        return rows.length > 0 ? parseInt(rows[0].total, 10) : 0;
    }
};

module.exports = NotificationModel;
