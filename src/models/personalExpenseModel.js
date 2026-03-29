const { databases, DATABASE_ID, PERSONAL_EXPENSES_COLLECTION_ID, Query, ID } = require('../config/appwrite');

const PersonalExpenseModel = {
    create: async (data) => {
        const doc = await databases.createDocument(DATABASE_ID, PERSONAL_EXPENSES_COLLECTION_ID, ID.unique(), {
            user_id: data.user_id,
            name: data.name,
            amount: data.amount,
            category: data.category || 'General',
            date: data.date || new Date().toISOString(),
            is_spent: data.is_spent ?? true, // true: I spent money, false: I received money (e.g. refund/bonus)
            description: data.description || '',
            is_paid: data.is_paid ?? false
        });
        return {
            id: doc.$id || doc.id,
            ...doc,
            createdAt: doc.$createdAt
        };
    },

    findByUser: async (userId) => {
        const result = await databases.listDocuments(DATABASE_ID, PERSONAL_EXPENSES_COLLECTION_ID, [
            Query.equal('user_id', userId),
            Query.orderDesc('date'),
        ]);
        return result.documents.map(doc => ({
            id: doc.$id || doc.id,
            ...doc,
            createdAt: doc.$createdAt
        }));
    },

    update: async (id, updates) => {
        const doc = await databases.updateDocument(DATABASE_ID, PERSONAL_EXPENSES_COLLECTION_ID, id, updates);
        return {
            id: doc.$id || doc.id,
            ...doc,
            createdAt: doc.$createdAt
        };
    },

    delete: async (id) => {
        return await databases.deleteDocument(DATABASE_ID, PERSONAL_EXPENSES_COLLECTION_ID, id);
    },

    findById: async (id) => {
        try {
            const doc = await databases.getDocument(DATABASE_ID, PERSONAL_EXPENSES_COLLECTION_ID, id);
            return {
                id: doc.$id || doc.id,
                ...doc,
                createdAt: doc.$createdAt
            };
        } catch (e) { return null; }
    }
};

module.exports = PersonalExpenseModel;
