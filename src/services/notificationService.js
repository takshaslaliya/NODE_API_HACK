const NotificationModel = require('../models/notificationModel');
const UserModel = require('../models/userModel');

/**
 * Notification Service — business logic for notifications
 */
const NotificationService = {
    /**
     * Admin sends a notification to one or more users
     */
    sendNotification: async (adminId, { user_ids, title, message, scheduled_at }) => {
        // Handle both single string and array of strings
        const targetIds = Array.isArray(user_ids) ? user_ids : [user_ids];

        if (targetIds.length === 0) {
            const err = new Error('At least one user_id is required.');
            err.statusCode = 400;
            throw err;
        }

        const results = await Promise.all(targetIds.map(async (user_id) => {
            try {
                // Verify target user exists and get details for templating
                const user = await UserModel.findById(user_id);
                if (!user) return { user_id, success: false, error: 'User not found' };

                // Handle template replacement
                let personalizedMessage = message
                    .replace(/{name}/g, user.full_name || 'User')
                    .replace(/{mobile}/g, user.mobile_number || '');

                const status = scheduled_at ? 'pending' : 'sent';

                const doc = await NotificationModel.create({
                    user_id,
                    title,
                    message: personalizedMessage,
                    scheduled_at: scheduled_at || null,
                    status
                });
                return { user_id, success: true, notification_id: doc.id, status };
            } catch (e) {
                return { user_id, success: false, error: e.message };
            }
        }));

        return results;
    },

    /**
     * Background task to process and "deliver" scheduled notifications
     */
    processScheduledNotifications: async () => {
        try {
            const pending = await NotificationModel.findPendingScheduled();
            if (pending.length === 0) return;

            console.log(`⏰ Processing ${pending.length} scheduled notification(s)...`);
            for (const n of pending) {
                await NotificationModel.updateStatus(n.id, 'sent');
                console.log(`   ✅ Notification ${n.id} delivered to user ${n.user_id}`);
            }
        } catch (e) {
            // If the failure is due to missing schema, log a helpful message once
            if (e.message.includes('Attribute not found')) {
                console.warn('⚠️ Notification scheduling is disabled: "status" and "scheduled_at" attributes are missing in Appwrite "Notifications" collection.');
            } else {
                console.error('❌ Error processing scheduled notifications:', e.message);
            }
        }
    },

    /**
     * Admin gets all notifications to track statuses
     */
    getAllNotifications: async () => {
        const notifications = await NotificationModel.findAll();

        // Enrich with user names for admin clarity
        const enriched = await Promise.all(notifications.map(async (n) => {
            const user = await UserModel.findById(n.user_id);
            return {
                ...n,
                user_name: user ? user.full_name : 'Unknown User'
            };
        }));

        return enriched;
    },

    /**
     * User gets their own notifications
     */
    getUserNotifications: async (userId) => {
        const notifications = await NotificationModel.findByUser(userId);
        const user = await UserModel.findById(userId);
        const userName = user ? user.full_name : 'Unknown User';

        return notifications.map(n => ({
            ...n,
            user_name: userName
        }));
    },

    /**
     * Admin gets notifications for a specific user (enriched with name)
     */
    getAdminUserNotifications: async (userId) => {
        const notifications = await NotificationModel.findByUser(userId);
        const user = await UserModel.findById(userId);
        const userName = user ? user.full_name : 'Unknown User';

        return notifications.map(n => ({
            ...n,
            user_name: userName
        }));
    },

    /**
     * User marks a notification as read
     */
    markAsRead: async (userId, notificationId) => {
        const notification = await NotificationModel.findById(notificationId);
        if (!notification) {
            const err = new Error('Notification not found.');
            err.statusCode = 404;
            throw err;
        }

        if (notification.user_id !== userId) {
            const err = new Error('You do not have permission to mark this notification as read.');
            err.statusCode = 403;
            throw err;
        }

        return await NotificationModel.markAsRead(notificationId);
    }
};

module.exports = NotificationService;
