const crypto = require('crypto');
const { query } = require('../config/db');

function format(row) {
    return {
        id: row.id,
        person_phone: row.person_phone,
        note: row.note,
        amount: row.amount === null || row.amount === undefined ? null : parseFloat(row.amount),
        is_auto: Boolean(row.group_member_id),
        created_at: row.created_at ? new Date(row.created_at).toISOString() : null,
    };
}

/** Free-text notes a user keeps about a person on the Settlement screen. */
const SettlementNoteModel = {
    create: async ({ user_id, person_phone, note, amount = null, group_member_id = null }) => {
        const id = crypto.randomBytes(8).toString('hex');
        await query(
            'INSERT INTO settlement_notes (id, user_id, person_phone, note, amount, group_member_id) VALUES (?, ?, ?, ?, ?, ?)',
            [id, user_id, person_phone, note, amount, group_member_id]
        );
        const rows = await query('SELECT * FROM settlement_notes WHERE id = ?', [id]);
        return format(rows[0]);
    },

    listFor: async (userId, personPhone) => {
        const rows = await query(
            'SELECT * FROM settlement_notes WHERE user_id = ? AND person_phone = ? ORDER BY created_at DESC LIMIT 200',
            [userId, personPhone]
        );
        return rows.map(format);
    },

    /** Note counts per person, for badges on the settlement list. */
    countsByPerson: async (userId) => {
        const rows = await query(
            'SELECT person_phone, COUNT(*) AS total FROM settlement_notes WHERE user_id = ? GROUP BY person_phone',
            [userId]
        );
        const out = {};
        for (const r of rows) out[r.person_phone] = Number(r.total);
        return out;
    },

    remove: async (userId, id) => {
        const res = await query('DELETE FROM settlement_notes WHERE id = ? AND user_id = ?', [id, userId]);
        return res.affectedRows === 1;
    },
};

module.exports = SettlementNoteModel;
