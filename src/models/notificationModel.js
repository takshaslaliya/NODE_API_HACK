const { databases, DATABASE_ID, NOTIFICATIONS_COLLECTION_ID, Query, ID } = require('../config/appwrite');

/**
 * Notification Model — database operations for notifications
 */
const NotificationModel = {
    /**
     * Create a new notification
     */
    create: async (data) => {
        const payload = {
            user_id: data.user_id,
            title: data.title,
            message: data.message,
            is_read: false
        };

        // Attempt to add status and scheduled_at if they might exist
        if (data.scheduled_at) payload.scheduled_at = data.scheduled_at;
        if (data.status) payload.status = data.status;

        try {
            const doc = await databases.createDocument(DATABASE_ID, NOTIFICATIONS_COLLECTION_ID, ID.unique(), payload);
            return {
                id: doc.$id,
                user_id: doc.user_id,
                title: doc.title,
                message: doc.message,
                is_read: doc.is_read,
                scheduled_at: doc.scheduled_at || null,
                status: doc.status || 'sent',
                created_at: doc.$createdAt
            };
        } catch (e) {
            // If attributes are missing, retry without them
            if (e.message.includes('Attribute not found')) {
                delete payload.scheduled_at;
                delete payload.status;
                const doc = await databases.createDocument(DATABASE_ID, NOTIFICATIONS_COLLECTION_ID, ID.unique(), payload);
                return {
                    id: doc.$id,
                    user_id: doc.user_id,
                    title: doc.title,
                    message: doc.message,
                    is_read: doc.is_read,
                    scheduled_at: null,
                    status: 'sent',
                    created_at: doc.$createdAt
                };
            }
            throw e;
        }
    },

    /**
     * Get all notifications (admin)
     */
    findAll: async () => {
        const result = await databases.listDocuments(DATABASE_ID, NOTIFICATIONS_COLLECTION_ID, [
            Query.orderDesc('$createdAt'),
            Query.limit(5000)
        ]);
        return result.documents.map(doc => ({
            id: doc.$id,
            user_id: doc.user_id,
            title: doc.title,
            message: doc.message,
            is_read: doc.is_read,
            scheduled_at: doc.scheduled_at || null,
            status: doc.status || 'sent',
            created_at: doc.$createdAt
        }));
    },

    /**
     * Get notifications for a specific user
     */
    findByUser: async (userId) => {
        const queryWithStatus = [
            Query.equal('user_id', userId),
            Query.equal('status', 'sent'),
            Query.orderDesc('$createdAt'),
            Query.limit(1000)
        ];

        try {
            const result = await databases.listDocuments(DATABASE_ID, NOTIFICATIONS_COLLECTION_ID, queryWithStatus);
            return result.documents.map(doc => ({
                id: doc.$id,
                user_id: doc.user_id,
                title: doc.title,
                message: doc.message,
                is_read: doc.is_read,
                scheduled_at: doc.scheduled_at || null,
                status: doc.status || 'sent',
                created_at: doc.$createdAt
            }));
        } catch (e) {
            if (e.message.includes('Attribute not found')) {
                // Fallback: Query without status
                const result = await databases.listDocuments(DATABASE_ID, NOTIFICATIONS_COLLECTION_ID, [
                    Query.equal('user_id', userId),
                    Query.orderDesc('$createdAt'),
                    Query.limit(1000)
                ]);
                return result.documents.map(doc => ({
                    id: doc.$id,
                    user_id: doc.user_id,
                    title: doc.title,
                    message: doc.message,
                    is_read: doc.is_read,
                    scheduled_at: null,
                    status: 'sent',
                    created_at: doc.$createdAt
                }));
            }
            throw e;
        }
    },

    /**
     * Mark notification as read
     */
    markAsRead: async (id) => {
        const doc = await databases.updateDocument(DATABASE_ID, NOTIFICATIONS_COLLECTION_ID, id, {
            is_read: true
        });
        return {
            id: doc.$id,
            is_read: doc.is_read
        };
    },

    /**
     * Find notification by ID
     */
    findById: async (id) => {
        try {
            const doc = await databases.getDocument(DATABASE_ID, NOTIFICATIONS_COLLECTION_ID, id);
            return {
                id: doc.$id,
                user_id: doc.user_id,
                is_read: doc.is_read,
                status: doc.status || 'sent'
            };
        } catch (e) {
            if (e.code === 404) return null;
            throw e;
        }
    },

    /**
     * Find pending notifications scheduled for now or earlier
     */
    findPendingScheduled: async () => {
        try {
            const now = new Date().toISOString();
            const result = await databases.listDocuments(DATABASE_ID, NOTIFICATIONS_COLLECTION_ID, [
                Query.equal('status', 'pending'),
                Query.lessThanEqual('scheduled_at', now),
                Query.limit(100)
            ]);
            return result.documents.map(doc => ({
                id: doc.$id,
                user_id: doc.user_id,
                title: doc.title,
                message: doc.message
            }));
        } catch (e) {
            if (e.message.includes('Attribute not found')) return [];
            throw e;
        }
    },

    /**
     * Update notification status
     */
    updateStatus: async (id, status) => {
        try {
            await databases.updateDocument(DATABASE_ID, NOTIFICATIONS_COLLECTION_ID, id, {
                status: status
            });
        } catch (e) {
            if (!e.message.includes('Attribute not found')) throw e;
        }
    },

    /**
     * Count unread notifications for a user
     */
    countUnreadByUser: async (userId) => {
        try {
            const result = await databases.listDocuments(DATABASE_ID, NOTIFICATIONS_COLLECTION_ID, [
                Query.equal('user_id', userId),
                Query.equal('is_read', false),
                Query.equal('status', 'sent'),
                Query.limit(1) // We only need the total
            ]);
            return result.total;
        } catch (e) {
            if (e.message.includes('Attribute not found')) {
                const result = await databases.listDocuments(DATABASE_ID, NOTIFICATIONS_COLLECTION_ID, [
                    Query.equal('user_id', userId),
                    Query.equal('is_read', false),
                    Query.limit(1)
                ]);
                return result.total;
            }
            return 0;
        }
    }
};

module.exports = NotificationModel;
