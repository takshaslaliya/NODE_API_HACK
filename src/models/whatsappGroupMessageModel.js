const { query, rawQuery } = require('../config/db');
const crypto = require('crypto');

const STATUS_NOT_SENT = 'message not send';
const STATUS_SENT = 'message send';

function generateId() {
    return crypto.randomBytes(8).toString('hex');
}

const WhatsappGroupMessageModel = {
    STATUS_NOT_SENT,
    STATUS_SENT,

    _format: (row) => {
        if (!row) return null;
        return {
            id: row.id,
            wa_message_id: row.wa_message_id,
            phone: row.phone,
            group_jid: row.group_jid,
            group_name: row.group_name,
            message: row.message,
            status: row.status,
            sent_to_api_at: row.sent_to_api_at ? new Date(row.sent_to_api_at).toISOString() : null,
            created_at: row.created_at ? new Date(row.created_at).toISOString() : null,
        };
    },

    /**
     * Store a manually sent WhatsApp group message with status 'message not send'.
     */
    create: async ({ wa_message_id, phone, group_jid, group_name, sender_jid = '', message }) => {
        const id = generateId();
        const waId = wa_message_id || id;

        await query(
            `INSERT IGNORE INTO whatsapp_group_messages
             (id, wa_message_id, phone, group_jid, group_name, sender_jid, message, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [id, waId, phone, group_jid, group_name, sender_jid, message, STATUS_NOT_SENT]
        );

        const rows = await query(
            'SELECT * FROM whatsapp_group_messages WHERE wa_message_id = ? LIMIT 1',
            [waId]
        );
        return rows.length > 0 ? WhatsappGroupMessageModel._format(rows[0]) : null;
    },

    /**
     * Fetch stored group messages and (unless peek=true) mark any unsent ones as 'message send'.
     */
    fetchAndMarkSent: async ({ phone = '919773134116', groupName = 'Claud Task', includeAll = false, peek = false } = {}) => {
        const conditions = ['phone = ?'];
        const params = [phone];

        if (groupName) {
            const lower = String(groupName).trim().toLowerCase();
            if (lower === 'claud task' || lower === 'claude task') {
                conditions.push('LOWER(TRIM(group_name)) IN (?, ?)');
                params.push('claud task', 'claude task');
            } else {
                conditions.push('LOWER(TRIM(group_name)) = ?');
                params.push(lower);
            }
        }

        if (!includeAll) {
            conditions.push('status = ?');
            params.push(STATUS_NOT_SENT);
        }

        const sql = `SELECT * FROM whatsapp_group_messages WHERE ${conditions.join(' AND ')} ORDER BY created_at ASC`;
        const rows = await query(sql, params);
        const formatted = rows.map(WhatsappGroupMessageModel._format);

        if (!peek) {
            const unsentIds = formatted.filter((m) => m.status === STATUS_NOT_SENT).map((m) => m.id);
            if (unsentIds.length > 0) {
                const now = new Date();
                const placeholders = unsentIds.map(() => '?').join(', ');
                await rawQuery(
                    `UPDATE whatsapp_group_messages SET status = ?, sent_to_api_at = ? WHERE id IN (${placeholders})`,
                    [STATUS_SENT, now, ...unsentIds]
                );
                const nowIso = now.toISOString();
                for (const item of formatted) {
                    if (item.status === STATUS_NOT_SENT) {
                        item.status = STATUS_SENT;
                        item.sent_to_api_at = nowIso;
                    }
                }
            }
        }

        return formatted;
    },
};

module.exports = WhatsappGroupMessageModel;
