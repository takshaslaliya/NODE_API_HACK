const { query } = require('../config/db');
const crypto = require('crypto');

function generateId() {
    return crypto.randomBytes(8).toString('hex');
}

const PersonalExpenseModel = {
    _formatExpense: (row) => {
        if (!row) return null;
        return {
            id: row.id,
            $id: row.id,
            user_id: row.user_id,
            name: row.name,
            amount: parseFloat(row.amount) || 0,
            category: row.category || 'General',
            date: row.date ? new Date(row.date).toISOString() : new Date().toISOString(),
            is_spent: Boolean(row.is_spent),
            description: row.description || '',
            is_paid: Boolean(row.is_paid),
            created_at: row.created_at,
            createdAt: row.created_at,
            $createdAt: row.created_at,
            updated_at: row.updated_at,
            $updatedAt: row.updated_at
        };
    },

    create: async (data) => {
        const id = data.id || generateId();
        const amount = parseFloat(data.amount) || 0;
        const isSpent = data.is_spent === false ? 0 : 1;
        const isPaid = data.is_paid === true ? 1 : 0;
        const date = data.date ? new Date(data.date) : new Date();

        await query(
            `INSERT INTO personal_expenses (id, user_id, name, amount, category, date, is_spent, description, is_paid)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                id,
                data.user_id,
                data.name,
                amount,
                data.category || 'General',
                date,
                isSpent,
                data.description || '',
                isPaid
            ]
        );

        return await PersonalExpenseModel.findById(id);
    },

    findByUser: async (userId) => {
        const rows = await query(
            'SELECT * FROM personal_expenses WHERE user_id = ? ORDER BY date DESC',
            [userId]
        );
        return rows.map(PersonalExpenseModel._formatExpense);
    },

    update: async (id, updates) => {
        const keys = Object.keys(updates);
        if (keys.length === 0) return await PersonalExpenseModel.findById(id);

        const setClauses = [];
        const values = [];

        for (const [key, val] of Object.entries(updates)) {
            let col = key;
            let finalVal = val;

            if (key === 'is_spent' || key === 'is_paid') {
                finalVal = val === true ? 1 : 0;
            } else if (key === 'amount') {
                finalVal = parseFloat(val) || 0;
            } else if (key === 'date') {
                finalVal = val ? new Date(val) : new Date();
            }

            setClauses.push(`\`${col}\` = ?`);
            values.push(finalVal);
        }

        values.push(id);

        await query(
            `UPDATE personal_expenses SET ${setClauses.join(', ')} WHERE id = ?`,
            values
        );

        return await PersonalExpenseModel.findById(id);
    },

    delete: async (id) => {
        await query('DELETE FROM personal_expenses WHERE id = ?', [id]);
        return true;
    },

    findById: async (id) => {
        const rows = await query('SELECT * FROM personal_expenses WHERE id = ? LIMIT 1', [id]);
        return rows.length > 0 ? PersonalExpenseModel._formatExpense(rows[0]) : null;
    }
};

module.exports = PersonalExpenseModel;
