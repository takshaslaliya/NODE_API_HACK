const { query, getPool } = require('../config/db');
const { getSearchVariations } = require('../utils/phoneUtils');
const crypto = require('crypto');

function generateId() {
    return crypto.randomBytes(8).toString('hex');
}

const GroupModel = {
    // ─── Formatters ──────────────────────────────────────────

    _formatGroup: (row) => {
        if (!row) return null;
        return {
            id: row.id,
            $id: row.id,
            name: row.name,
            created_by: row.created_by,
            description: row.description || '',
            parent_id: row.parent_id || null,
            total_expense: parseFloat(row.total_expense) || 0,
            exclude_from_stats: Boolean(row.exclude_from_stats),
            group_photo_url: row.group_photo_url || '',
            group_photo_delete_url: row.group_photo_delete_url || '',
            created_at: row.created_at,
            $createdAt: row.created_at,
            updated_at: row.updated_at,
            $updatedAt: row.updated_at
        };
    },

    _formatMember: (row) => {
        if (!row) return null;
        return {
            id: row.id,
            $id: row.id,
            group_id: row.group_id,
            user_id: row.user_id || null,
            added_by: row.added_by,
            name: row.name,
            phone_number: row.phone_number,
            is_registered: Boolean(row.is_registered),
            expense_amount: parseFloat(row.expense_amount) || 0,
            is_paid: Boolean(row.is_paid),
            paid_amount: parseFloat(row.paid_amount) || 0,
            // What is still owed: 0 once fully paid, otherwise amount minus partial payments.
            remaining_amount: row.is_paid ? 0 : Math.max(0, Math.round(((parseFloat(row.expense_amount) || 0) - (parseFloat(row.paid_amount) || 0)) * 100) / 100),
            upi_id: row.upi_id || '',
            to_user_id: row.to_user_id || '',
            to_name: row.to_name || '',
            to_phone_number: row.to_phone_number || '',
            to_upi_id: row.to_upi_id || '',
            joined_at: row.created_at,
            created_at: row.created_at,
            $createdAt: row.created_at,
            updated_at: row.updated_at,
            $updatedAt: row.updated_at
        };
    },

    // ─── GROUPS ──────────────────────────────────────────────

    create: async (data) => {
        const id = data.id || generateId();
        const totalExpense = parseFloat(data.total_expense) || 0;
        const excludeFromStats = data.exclude_from_stats === true ? 1 : 0;

        await query(
            `INSERT INTO \`groups\` (id, name, created_by, description, parent_id, total_expense, group_photo_url, group_photo_delete_url, exclude_from_stats)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                id,
                data.name,
                data.created_by,
                data.description || '',
                data.parent_id || null,
                totalExpense,
                data.group_photo_url || '',
                data.group_photo_delete_url || '',
                excludeFromStats
            ]
        );

        return await GroupModel.findById(id);
    },

    findByIds: async (ids) => {
        if (!ids.length) return [];
        const rows = await query('SELECT * FROM `groups` WHERE id IN (' + ids.map(() => '?').join(',') + ')', ids);
        const byId = new Map(rows.map(row => [row.id, GroupModel._formatGroup(row)]));
        return ids.map(id => byId.get(id)).filter(Boolean);
    },

    membersByGroup: async (groups) => {
        const result = new Map(groups.map(group => [group.id, []]));
        if (!groups.length) return result;
        const rows = await query('SELECT * FROM group_members WHERE group_id IN (' +
            groups.map(() => '?').join(',') + ') ORDER BY created_at ASC', [...result.keys()]);
        for (const row of rows) result.get(row.group_id).push(GroupModel._formatMember(row));
        return result;
    },

    findById: async (id) => {
        const rows = await query('SELECT * FROM `groups` WHERE id = ? LIMIT 1', [id]);
        return rows.length > 0 ? GroupModel._formatGroup(rows[0]) : null;
    },

    findByCreator: async (userId) => {
        const rows = await query(
            'SELECT * FROM `groups` WHERE created_by = ? ORDER BY created_at DESC',
            [userId]
        );
        return rows.map(GroupModel._formatGroup);
    },

    getSubGroups: async (parentId) => {
        const rows = await query(
            'SELECT * FROM `groups` WHERE parent_id = ? ORDER BY created_at DESC',
            [parentId]
        );
        return rows.map(GroupModel._formatGroup);
    },

    update: async (id, updates) => {
        const keys = Object.keys(updates);
        if (keys.length === 0) return await GroupModel.findById(id);

        const setClauses = [];
        const values = [];

        for (const [key, val] of Object.entries(updates)) {
            let col = key;
            let finalVal = val;

            if (key === 'exclude_from_stats') {
                finalVal = val === true ? 1 : 0;
            } else if (key === 'total_expense') {
                finalVal = parseFloat(val) || 0;
            }

            setClauses.push(`\`${col}\` = ?`);
            values.push(finalVal);
        }

        values.push(id);

        await query(
            `UPDATE \`groups\` SET ${setClauses.join(', ')} WHERE id = ?`,
            values
        );

        return await GroupModel.findById(id);
    },

    deleteById: async (id) => {
        // Delete all members in group first, then delete group
        await query('DELETE FROM group_members WHERE group_id = ?', [id]);
        await query('DELETE FROM `groups` WHERE id = ?', [id]);
        return true;
    },

    findAll: async () => {
        const rows = await query('SELECT * FROM `groups` ORDER BY created_at DESC');
        return rows.map(GroupModel._formatGroup);
    },

    // ─── GROUP MEMBERS ───────────────────────────────────────

    addMember: async ({ group_id, user_id, added_by, name, phone_number, is_registered, expense_amount, is_paid, upi_id, to_user_id, to_name, to_phone_number, to_upi_id }) => {
        const id = generateId();
        const isReg = is_registered === true ? 1 : 0;
        const isP = is_paid === true ? 1 : 0;
        const expAmt = parseFloat(expense_amount) || 0;

        await query(
            `INSERT INTO group_members (id, group_id, user_id, added_by, name, phone_number, is_registered, expense_amount, is_paid, upi_id, to_user_id, to_name, to_phone_number, to_upi_id)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                id,
                group_id,
                user_id || null,
                added_by || '',
                name || '',
                phone_number || '',
                isReg,
                expAmt,
                isP,
                upi_id || '',
                to_user_id || '',
                to_name || '',
                to_phone_number || '',
                to_upi_id || ''
            ]
        );

        return await GroupModel.findMemberById(id);
    },

    findMember: async (group_id, user_id, phone_number = '') => {
        let sql = 'SELECT * FROM group_members WHERE group_id = ? AND (';
        const params = [group_id];

        const conditions = [];
        if (user_id) {
            conditions.push('user_id = ?');
            params.push(user_id);
        }

        if (phone_number) {
            const variations = getSearchVariations(phone_number);
            const placeholders = variations.map(() => '?').join(', ');
            conditions.push(`phone_number IN (${placeholders})`);
            params.push(...variations);
        }

        if (conditions.length === 0) return null;

        sql += conditions.join(' OR ') + ') LIMIT 1';

        const rows = await query(sql, params);
        return rows.length > 0 ? GroupModel._formatMember(rows[0]) : null;
    },

    claimMemberships: async (user_id, phone_number) => {
        if (!user_id || !phone_number) return 0;

        const variations = getSearchVariations(phone_number);
        const placeholders = variations.map(() => '?').join(', ');

        const unclaimedRows = await query(
            `SELECT * FROM group_members WHERE phone_number IN (${placeholders}) AND (user_id IS NULL OR user_id = '')`,
            variations
        );

        if (unclaimedRows.length === 0) return 0;

        let claimCount = 0;
        for (const doc of unclaimedRows) {
            try {
                await query(
                    'UPDATE group_members SET user_id = ?, is_registered = 1 WHERE id = ?',
                    [user_id, doc.id]
                );
                claimCount++;

                // Parent group inheritance
                const group = await GroupModel.findById(doc.group_id);
                if (group && group.parent_id) {
                    const isParentMember = await GroupModel.findMember(group.parent_id, user_id, phone_number);
                    if (!isParentMember) {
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
                console.error(`[GroupModel] Failed to claim member ${doc.id}:`, err.message);
            }
        }

        return claimCount;
    },

    findMemberByPhone: async (group_id, phone_number) => {
        const variations = getSearchVariations(phone_number);
        const placeholders = variations.map(() => '?').join(', ');

        const rows = await query(
            `SELECT * FROM group_members WHERE group_id = ? AND phone_number IN (${placeholders}) LIMIT 1`,
            [group_id, ...variations]
        );
        return rows.length > 0 ? GroupModel._formatMember(rows[0]) : null;
    },

    findMemberById: async (memberId) => {
        const rows = await query('SELECT * FROM group_members WHERE id = ? LIMIT 1', [memberId]);
        return rows.length > 0 ? GroupModel._formatMember(rows[0]) : null;
    },

    updateMember: async (memberId, updates) => {
        const keys = Object.keys(updates);
        if (keys.length === 0) return await GroupModel.findMemberById(memberId);

        const setClauses = [];
        const values = [];

        for (const [key, val] of Object.entries(updates)) {
            let col = key;
            let finalVal = val;

            if (key === 'is_registered' || key === 'is_paid') {
                finalVal = val === true ? 1 : 0;
            } else if (key === 'expense_amount' || key === 'paid_amount') {
                finalVal = parseFloat(val) || 0;
            }

            setClauses.push(`\`${col}\` = ?`);
            values.push(finalVal);
        }

        values.push(memberId);

        await query(
            `UPDATE group_members SET ${setClauses.join(', ')} WHERE id = ?`,
            values
        );

        return await GroupModel.findMemberById(memberId);
    },

    getMembers: async (group_id) => {
        const rows = await query(
            'SELECT * FROM group_members WHERE group_id = ? ORDER BY created_at ASC',
            [group_id]
        );
        return rows.map(GroupModel._formatMember);
    },

    removeMember: async (memberDocId) => {
        await query('DELETE FROM group_members WHERE id = ?', [memberDocId]);
        return true;
    },

    getGroupsByUser: async (userId, phoneNumber = '') => {
        const conditions = ['user_id = ?'];
        const params = [userId];

        if (phoneNumber) {
            const variations = getSearchVariations(phoneNumber);
            const placeholders = variations.map(() => '?').join(', ');
            conditions.push(`phone_number IN (${placeholders})`);
            params.push(...variations);
        }

        const rows = await query(
            `SELECT DISTINCT group_id FROM group_members WHERE ${conditions.join(' OR ')}`,
            params
        );
        return rows.map(r => r.group_id);
    },

    getMemberDocsByUser: async (userId, phoneNumber = '') => {
        const conditions = [
            'user_id = ?',
            'to_user_id = ?',
            'added_by = ?'
        ];
        const params = [userId, userId, userId];

        if (phoneNumber) {
            const variations = getSearchVariations(phoneNumber);
            const placeholders = variations.map(() => '?').join(', ');
            conditions.push(`phone_number IN (${placeholders})`);
            params.push(...variations);
            conditions.push(`to_phone_number IN (${placeholders})`);
            params.push(...variations);
        }

        const rows = await query(
            `SELECT * FROM group_members WHERE ${conditions.join(' OR ')} ORDER BY created_at DESC`,
            params
        );

        return rows.map(GroupModel._formatMember);
    },
};

module.exports = GroupModel;
