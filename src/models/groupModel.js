const { databases, DATABASE_ID, GROUPS_COLLECTION_ID, GROUP_MEMBERS_COLLECTION_ID, Query, ID } = require('../config/appwrite');
const { getSearchVariations } = require('../utils/phoneUtils');

const GroupModel = {
    // ─── GROUPS ────────────────────────────────────────────

    create: async (data) => {
        const doc = await databases.createDocument(DATABASE_ID, GROUPS_COLLECTION_ID, ID.unique(), {
            name: data.name,
            created_by: data.created_by,
            description: data.description || '',
            parent_id: data.parent_id || '',
            total_expense: data.total_expense || 0,
            exclude_from_stats: data.exclude_from_stats || false
        });
        return {
            id: doc.$id, name: doc.name, created_by: doc.created_by,
            description: doc.description, parent_id: doc.parent_id || null,
            total_expense: doc.total_expense || 0,
            exclude_from_stats: doc.exclude_from_stats || false,
            group_photo_url: doc.group_photo_url || '',
            group_photo_delete_url: doc.group_photo_delete_url || '',
            created_at: doc.$createdAt,
        };
    },

    findById: async (id) => {
        try {
            const doc = await databases.getDocument(DATABASE_ID, GROUPS_COLLECTION_ID, id);
            return {
                id: doc.$id, name: doc.name, created_by: doc.created_by,
                description: doc.description, parent_id: doc.parent_id || null,
                total_expense: doc.total_expense || 0,
                exclude_from_stats: doc.exclude_from_stats || false,
                group_photo_url: doc.group_photo_url || '',
                group_photo_delete_url: doc.group_photo_delete_url || '',
                created_at: doc.$createdAt,
            };
        } catch (e) {
            if (e.code === 404) return null;
            throw e;
        }
    },

    findByCreator: async (userId) => {
        const result = await databases.listDocuments(DATABASE_ID, GROUPS_COLLECTION_ID, [
            Query.equal('created_by', userId),
            Query.orderDesc('$createdAt'),
            Query.limit(5000),
        ]);
        return result.documents.map(doc => ({
            id: doc.$id, name: doc.name, created_by: doc.created_by,
            description: doc.description, parent_id: doc.parent_id || null,
            total_expense: doc.total_expense || 0,
            exclude_from_stats: doc.exclude_from_stats || false,
            group_photo_url: doc.group_photo_url || '',
            group_photo_delete_url: doc.group_photo_delete_url || '',
            created_at: doc.$createdAt,
        }));
    },

    getSubGroups: async (parentId) => {
        const result = await databases.listDocuments(DATABASE_ID, GROUPS_COLLECTION_ID, [
            Query.equal('parent_id', parentId),
            Query.orderDesc('$createdAt'),
            Query.limit(5000),
        ]);
        return result.documents.map(doc => ({
            id: doc.$id, name: doc.name, created_by: doc.created_by,
            description: doc.description, parent_id: doc.parent_id || null,
            total_expense: doc.total_expense || 0,
            exclude_from_stats: doc.exclude_from_stats || false,
            group_photo_url: doc.group_photo_url || '',
            group_photo_delete_url: doc.group_photo_delete_url || '',
            created_at: doc.$createdAt,
        }));
    },

    update: async (id, updates) => {
        const doc = await databases.updateDocument(DATABASE_ID, GROUPS_COLLECTION_ID, id, updates);
        return {
            id: doc.$id, name: doc.name, created_by: doc.created_by,
            description: doc.description, parent_id: doc.parent_id || null,
            total_expense: doc.total_expense || 0,
            exclude_from_stats: doc.exclude_from_stats || false,
            group_photo_url: doc.group_photo_url || '',
            group_photo_delete_url: doc.group_photo_delete_url || '',
            created_at: doc.$createdAt,
        };
    },

    deleteById: async (id) => {
        // 1. Find all member records for this group
        const membersResult = await databases.listDocuments(DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID, [
            Query.equal('group_id', id),
            Query.limit(500)
        ]);
        
        // 2. Delete all member records
        if (membersResult.documents.length > 0) {
            await Promise.all(membersResult.documents.map(doc => 
                databases.deleteDocument(DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID, doc.$id || doc.id)
            ));
        }

        // 3. Delete the group itself
        await databases.deleteDocument(DATABASE_ID, GROUPS_COLLECTION_ID, id);
    },

    /**
     * Get all groups (admin only)
     */
    findAll: async () => {
        const result = await databases.listDocuments(DATABASE_ID, GROUPS_COLLECTION_ID, [
            Query.orderDesc('$createdAt'),
            Query.limit(5000),
        ]);
        return result.documents.map(doc => ({
            id: doc.$id, name: doc.name, created_by: doc.created_by,
            description: doc.description, parent_id: doc.parent_id || null,
            total_expense: doc.total_expense || 0,
            exclude_from_stats: doc.exclude_from_stats || false,
            group_photo_url: doc.group_photo_url || '',
            group_photo_delete_url: doc.group_photo_delete_url || '',
            created_at: doc.$createdAt,
        }));
    },

    // ─── GROUP MEMBERS ─────────────────────────────────────

    addMember: async ({ group_id, user_id, added_by, name, phone_number, is_registered, expense_amount, is_paid, upi_id, to_user_id, to_name, to_phone_number, to_upi_id }) => {
        const doc = await databases.createDocument(DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID, ID.unique(), {
            group_id,
            user_id: user_id || '',
            added_by,
            name,
            phone_number,
            is_registered: is_registered || false,
            expense_amount: expense_amount || 0,
            is_paid: is_paid || false,
            upi_id: upi_id || '',
            to_user_id: to_user_id || '',
            to_name: to_name || '',
            to_phone_number: to_phone_number || '',
            to_upi_id: to_upi_id || '',
        });
        return {
            id: doc.$id, group_id: doc.group_id, user_id: doc.user_id || null,
            added_by: doc.added_by, name: doc.name, phone_number: doc.phone_number,
            is_registered: doc.is_registered, expense_amount: doc.expense_amount || 0,
            is_paid: doc.is_paid || false,
            upi_id: doc.upi_id || '',
            to_user_id: doc.to_user_id || '',
            to_name: doc.to_name || '',
            to_phone_number: doc.to_phone_number || '',
            to_upi_id: doc.to_upi_id || '',
            joined_at: doc.$createdAt,
        };
    },

    findMember: async (group_id, user_id, phone_number = '') => {
        const queries = [Query.equal('group_id', group_id)];
        
        const memberQueries = [Query.equal('user_id', user_id)];
        if (phone_number) {
            memberQueries.push(Query.equal('phone_number', phone_number));
        }

        queries.push(memberQueries.length > 1 ? Query.or(memberQueries) : memberQueries[0]);

        const result = await databases.listDocuments(DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID, [
            ...queries,
            Query.limit(1),
        ]);
        return result.documents.length > 0 ? result.documents[0] : null;
    },

    claimMemberships: async (user_id, phone_number) => {
        if (!user_id || !phone_number) return 0;

        // 1. Find all memberships with this phone number but NO user_id
        const result = await databases.listDocuments(DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID, [
            Query.equal('phone_number', phone_number),
            Query.equal('user_id', ''),
            Query.limit(100) 
        ]);

        if (result.documents.length === 0) return 0;

        // 2. Claim these documents and handle parent associations
        let claimCount = 0;
        for (const doc of result.documents) {
            try {
                // Claim the membership
                await databases.updateDocument(DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID, doc.$id, {
                    user_id: user_id,
                    is_registered: true
                });
                claimCount++;

                // ─── Parent Group Inheritance ───
                // If this was a subgroup, ensure the user is also in the parent group
                const group = await GroupModel.findById(doc.group_id);
                if (group && group.parent_id) {
                    const isParentMember = await GroupModel.findMember(group.parent_id, user_id, phone_number);
                    if (!isParentMember) {
                        console.log(`🔗 Auto-adding user ${user_id} to parent group ${group.parent_id} via subgroup claim.`);
                        await GroupModel.addMember({
                            group_id: group.parent_id,
                            user_id: user_id,
                            name: doc.name || 'Member',
                            phone_number: phone_number,
                            is_registered: true
                        });
                    }
                }
            } catch (err) {
                console.error(`[GroupModel] Failed to claim doc ${doc.$id}:`, err.message);
            }
        }

        return claimCount;
    },

    findMemberByPhone: async (group_id, phone_number) => {
        const result = await databases.listDocuments(DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID, [
            Query.equal('group_id', group_id),
            Query.equal('phone_number', phone_number),
            Query.limit(1),
        ]);
        return result.documents.length > 0 ? result.documents[0] : null;
    },

    findMemberById: async (memberId) => {
        try {
            const doc = await databases.getDocument(DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID, memberId);
            return {
                id: doc.$id, group_id: doc.group_id, user_id: doc.user_id || null,
                added_by: doc.added_by, name: doc.name, phone_number: doc.phone_number,
                is_registered: doc.is_registered, expense_amount: doc.expense_amount || 0,
                is_paid: doc.is_paid || false,
                upi_id: doc.upi_id || '',
                to_user_id: doc.to_user_id || '',
                to_name: doc.to_name || '',
                to_phone_number: doc.to_phone_number || '',
                to_upi_id: doc.to_upi_id || '',
                joined_at: doc.$createdAt,
            };
        } catch (e) {
            if (e.code === 404) return null;
            throw e;
        }
    },

    updateMember: async (memberId, updates) => {
        const doc = await databases.updateDocument(DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID, memberId, updates);
        return {
            id: doc.$id, group_id: doc.group_id, user_id: doc.user_id || null,
            added_by: doc.added_by, name: doc.name, phone_number: doc.phone_number,
            is_registered: doc.is_registered, expense_amount: doc.expense_amount || 0,
            is_paid: doc.is_paid || false,
            upi_id: doc.upi_id || '',
            to_user_id: doc.to_user_id || '',
            to_name: doc.to_name || '',
            to_phone_number: doc.to_phone_number || '',
            to_upi_id: doc.to_upi_id || '',
            joined_at: doc.$createdAt,
        };
    },

    getMembers: async (group_id) => {
        const result = await databases.listDocuments(DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID, [
            Query.equal('group_id', group_id),
            Query.limit(5000),
        ]);
        return result.documents.map(doc => ({
            id: doc.$id, group_id: doc.group_id, user_id: doc.user_id || null,
            added_by: doc.added_by, name: doc.name, phone_number: doc.phone_number,
            is_registered: doc.is_registered, expense_amount: doc.expense_amount || 0,
            is_paid: doc.is_paid || false,
            upi_id: doc.upi_id || '',
            to_user_id: doc.to_user_id || '',
            to_name: doc.to_name || '',
            to_phone_number: doc.to_phone_number || '',
            to_upi_id: doc.to_upi_id || '',
            joined_at: doc.$createdAt,
        }));
    },

    removeMember: async (memberDocId) => {
        await databases.deleteDocument(DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID, memberDocId);
    },

    getGroupsByUser: async (userId, phoneNumber = '') => {
        const queries = [Query.equal('user_id', userId)];
        if (phoneNumber) {
            const variations = getSearchVariations(phoneNumber);
            variations.forEach(v => queries.push(Query.equal('phone_number', v)));
        }

        const result = await databases.listDocuments(DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID, [
            queries.length > 1 ? Query.or(queries) : queries[0],
            Query.limit(5000),
        ]);
        return [...new Set(result.documents.map(doc => doc.group_id))];
    },

    getMemberDocsByUser: async (userId, phoneNumber = '') => {
        const payerQueries = [Query.equal('user_id', userId)];
        const creditorQueries = [Query.equal('to_user_id', userId)];

        if (phoneNumber) {
            const variations = getSearchVariations(phoneNumber);
            variations.forEach(v => {
                payerQueries.push(Query.equal('phone_number', v));
                creditorQueries.push(Query.equal('to_phone_number', v));
            });
        }

        const consolidatedQuery = [
            Query.or([
                payerQueries.length > 1 ? Query.or(payerQueries) : payerQueries[0],
                creditorQueries.length > 1 ? Query.or(creditorQueries) : creditorQueries[0],
                Query.equal('added_by', userId)
            ]),
            Query.limit(500),
        ];

        const result = await databases.listDocuments(DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID, consolidatedQuery);
        return result.documents.map(doc => ({
            id: doc.$id || doc.id,
            group_id: doc.group_id,
            user_id: doc.user_id || null,
            added_by: doc.added_by,
            name: doc.name,
            phone_number: doc.phone_number,
            is_registered: doc.is_registered,
            expense_amount: parseFloat(doc.expense_amount) || 0,
            is_paid: doc.is_paid || false,
            upi_id: doc.upi_id || '',
            to_user_id: doc.to_user_id || '',
            to_name: doc.to_name || '',
            to_phone_number: doc.to_phone_number || '',
            to_upi_id: doc.to_upi_id || '',
            joined_at: doc.$createdAt || doc.date,
        }));
    },
};

module.exports = GroupModel;
