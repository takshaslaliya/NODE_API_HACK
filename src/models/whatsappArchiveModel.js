const { query, rawQuery } = require('../config/db');

/**
 * Permanent archive of every WhatsApp chat / message seen by a linked account.
 * Rows are never deleted: "delete for everyone" only sets is_deleted = 1.
 */

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS wa_pending_revokes (
    user_id VARCHAR(64) NOT NULL, wa_message_id VARCHAR(128) NOT NULL,
    deleted_at BIGINT NOT NULL, PRIMARY KEY (user_id, wa_message_id), INDEX (deleted_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS \`wa_chats\` (
    \`user_id\` VARCHAR(64) NOT NULL,
    \`jid\` VARCHAR(128) NOT NULL,
    \`name\` VARCHAR(255) DEFAULT NULL,
    \`is_group\` TINYINT(1) NOT NULL DEFAULT 0,
    \`last_message_at\` BIGINT NOT NULL DEFAULT 0,
    \`last_message_preview\` VARCHAR(255) DEFAULT NULL,
    \`unread_count\` INT NOT NULL DEFAULT 0,
    \`created_at\` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    \`updated_at\` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (\`user_id\`, \`jid\`),
    INDEX \`idx_wa_chats_recent\` (\`user_id\`, \`last_message_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS \`wa_messages\` (
    \`id\` BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    \`user_id\` VARCHAR(64) NOT NULL,
    \`chat_jid\` VARCHAR(128) NOT NULL,
    \`wa_message_id\` VARCHAR(128) NOT NULL,
    \`from_me\` TINYINT(1) NOT NULL DEFAULT 0,
    \`sender_jid\` VARCHAR(128) DEFAULT NULL,
    \`sender_name\` VARCHAR(255) DEFAULT NULL,
    \`msg_type\` VARCHAR(32) NOT NULL DEFAULT 'text',
    \`text\` TEXT,
    \`quoted_text\` TEXT,
    \`media_mime\` VARCHAR(128) DEFAULT NULL,
    \`media_file\` VARCHAR(255) DEFAULT NULL,
    \`file_name\` VARCHAR(255) DEFAULT NULL,
    \`media_status\` VARCHAR(16) NOT NULL DEFAULT 'none',
    \`timestamp\` BIGINT NOT NULL DEFAULT 0,
    \`is_deleted\` TINYINT(1) NOT NULL DEFAULT 0,
    \`deleted_at\` BIGINT DEFAULT NULL,
    \`is_edited\` TINYINT(1) NOT NULL DEFAULT 0,
    \`edited_text\` TEXT,
    \`raw\` MEDIUMTEXT,
    \`created_at\` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    \`updated_at\` TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    UNIQUE KEY \`uq_wa_msg\` (\`user_id\`, \`wa_message_id\`),
    INDEX \`idx_wa_msg_updated\` (\`user_id\`, \`chat_jid\`, \`updated_at\`),
    INDEX \`idx_wa_msg_chat\` (\`user_id\`, \`chat_jid\`, \`timestamp\`),
    INDEX \`idx_wa_msg_deleted\` (\`user_id\`, \`is_deleted\`, \`deleted_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
`;

let schemaReady = null;

const formatMessage = (r) => ({
    id: Number(r.id),
    chat_jid: r.chat_jid,
    wa_message_id: r.wa_message_id,
    from_me: !!r.from_me,
    sender_jid: r.sender_jid,
    sender_name: r.sender_name,
    type: r.msg_type,
    text: r.text,
    quoted_text: r.quoted_text,
    media_mime: r.media_mime,
    file_name: r.file_name,
    has_media: r.media_status !== 'none',
    media_status: r.media_status,
    timestamp: Number(r.timestamp),
    is_deleted: !!r.is_deleted,
    deleted_at: r.deleted_at ? Number(r.deleted_at) : null,
    is_edited: !!r.is_edited,
    edited_text: r.edited_text,
    ...(r.chat_name !== undefined ? { chat_name: r.chat_name } : {}),
});

const formatChat = (r) => ({
    jid: r.jid,
    name: r.name,
    is_group: !!r.is_group,
    last_message_at: Number(r.last_message_at),
    last_message_preview: r.last_message_preview,
    unread_count: Number(r.unread_count),
    deleted_count: r.deleted_count !== undefined ? Number(r.deleted_count) : 0,
});

// Both writers reconcile after committing. Whichever arrives last sees both rows.
async function reconcileRevoke(userId, messageId) {
    const ids = [userId, messageId];
    const result = await query(
        'UPDATE wa_messages m JOIN wa_pending_revokes r USING (user_id, wa_message_id) ' +
        'SET m.is_deleted = 1, m.deleted_at = r.deleted_at ' +
        'WHERE m.user_id = ? AND m.wa_message_id = ? AND m.is_deleted = 0', ids);
    if (result.affectedRows) {
        await query('DELETE FROM wa_pending_revokes WHERE user_id = ? AND wa_message_id = ?', ids);
    }
    return result.affectedRows > 0;
}

const WhatsappArchiveModel = {
    ensureSchema: () => {
        if (!schemaReady) {
            const statements = SCHEMA_SQL.split(';').map((s) => s.trim()).filter(Boolean);
            schemaReady = statements
                .reduce((p, sql) => p.then(() => rawQuery(sql)), Promise.resolve())
                .then(async () => {
                    // Finish interrupted saves after restart, then bound stale markers.
                    await rawQuery('UPDATE wa_messages m JOIN wa_pending_revokes r USING (user_id, wa_message_id) ' +
                        'SET m.is_deleted = 1, m.deleted_at = r.deleted_at WHERE m.is_deleted = 0');
                    await rawQuery('DELETE r FROM wa_pending_revokes r LEFT JOIN wa_messages m USING (user_id, wa_message_id) ' +
                        'WHERE m.is_deleted = 1 OR r.deleted_at < ?', [Date.now() - 30 * 86400000]);
                })
                .catch((err) => {
                schemaReady = null;
                throw err;
            });
        }
        return schemaReady;
    },

    /** Create or update a chat. Name is only overwritten when a new one is given. */
    upsertChat: async ({ userId, jid, name = null, isGroup = false, lastMessageAt = null, preview = null, incrementUnread = false }) => {
        await query(
            `INSERT INTO wa_chats (user_id, jid, name, is_group, last_message_at, last_message_preview, unread_count)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
                name = COALESCE(VALUES(name), name),
                is_group = VALUES(is_group),
                last_message_preview = IF(VALUES(last_message_at) >= last_message_at AND VALUES(last_message_preview) IS NOT NULL, VALUES(last_message_preview), last_message_preview),
                last_message_at = GREATEST(last_message_at, VALUES(last_message_at)),
                unread_count = unread_count + VALUES(unread_count)`,
            [userId, jid, name, isGroup ? 1 : 0, lastMessageAt || 0, preview, incrementUnread ? 1 : 0]
        );
    },

    /** Set a chat's display name, creating the chat row if needed. */
    setChatName: async (userId, jid, name, isGroup) => {
        if (!name) return;
        await query(
            `INSERT INTO wa_chats (user_id, jid, name, is_group) VALUES (?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE name = VALUES(name)`,
            [userId, jid, name, isGroup ? 1 : 0]
        );
    },

    /** Saved contact name: update an existing chat only (never create one). */
    setChatNameIfExists: async (userId, jid, name) => {
        if (!name) return;
        await query(`UPDATE wa_chats SET name = ? WHERE user_id = ? AND jid = ?`, [name, userId, jid]);
    },

    /** Set a contact's name only where the chat has none yet (push names must not override saved names). */
    setChatNameIfEmpty: async (userId, jid, name) => {
        if (!name) return;
        await query(
            `UPDATE wa_chats SET name = ? WHERE user_id = ? AND jid = ? AND (name IS NULL OR name = '')`,
            [name, userId, jid]
        );
    },

    /** Insert a message; returns true if it was new. Existing rows are left untouched. */
    insertMessage: async (m) => {
        const res = await query(
            `INSERT IGNORE INTO wa_messages
             (user_id, chat_jid, wa_message_id, from_me, sender_jid, sender_name, msg_type, text, quoted_text,
              media_mime, file_name, media_status, timestamp, raw)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                m.userId, m.chatJid, m.waMessageId, m.fromMe ? 1 : 0, m.senderJid || null, m.senderName || null,
                m.type, m.text || null, m.quotedText || null, m.mediaMime || null, m.fileName || null,
                m.mediaStatus || 'none', m.timestamp || Date.now(), m.raw || null,
            ]
        );
        await reconcileRevoke(m.userId, m.waMessageId);
        return res.affectedRows > 0;
    },

    setMediaResult: async (userId, waMessageId, { file = null, status }) => {
        await query(
            `UPDATE wa_messages SET media_file = COALESCE(?, media_file), media_status = ? WHERE user_id = ? AND wa_message_id = ?`,
            [file, status, userId, waMessageId]
        );
    },

    /** "Delete for everyone" — keep the row, only flag it. */
    markDeleted: async (userId, waMessageId) => {
        await query(
            'INSERT IGNORE INTO wa_pending_revokes (user_id, wa_message_id, deleted_at) VALUES (?, ?, ?)',
            [userId, waMessageId, Date.now()]);
        return reconcileRevoke(userId, waMessageId);
    },

    /** Edits keep the original text in `text` and the new one in `edited_text`. */
    markEdited: async (userId, waMessageId, newText) => {
        await query(
            `UPDATE wa_messages SET is_edited = 1, edited_text = ? WHERE user_id = ? AND wa_message_id = ?`,
            [newText, userId, waMessageId]
        );
    },

    getMessageByWaId: async (userId, waMessageId) => {
        const rows = await query(`SELECT * FROM wa_messages WHERE user_id = ? AND wa_message_id = ? LIMIT 1`, [userId, waMessageId]);
        return rows[0] || null;
    },

    getMessageRow: async (userId, id) => {
        const rows = await query(`SELECT * FROM wa_messages WHERE user_id = ? AND id = ? LIMIT 1`, [userId, id]);
        return rows[0] || null;
    },

    listChats: async (userId, { search = '', groupsOnly = false } = {}) => {
        const conds = ['c.user_id = ?'];
        const params = [userId];
        if (groupsOnly) conds.push('c.is_group = 1');
        if (search) {
            conds.push('(c.name LIKE ? OR c.jid LIKE ?)');
            params.push(`%${search}%`, `%${search}%`);
        }
        const rows = await query(
            `SELECT c.*, (SELECT COUNT(*) FROM wa_messages m WHERE m.user_id = c.user_id AND m.chat_jid = c.jid AND m.is_deleted = 1) AS deleted_count
             FROM wa_chats c WHERE ${conds.join(' AND ')}
             ORDER BY c.last_message_at DESC LIMIT 500`,
            params
        );
        return rows.map(formatChat);
    },

    getChat: async (userId, jid) => {
        const rows = await query(`SELECT * FROM wa_chats WHERE user_id = ? AND jid = ? LIMIT 1`, [userId, jid]);
        return rows[0] ? formatChat(rows[0]) : null;
    },

    /** Messages in a chat, oldest first. `before` (ms timestamp) pages backwards. */
    listMessages: async (userId, jid, { before = null, limit = 50 } = {}) => {
        const lim = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);
        const conds = ['user_id = ?', 'chat_jid = ?'];
        const params = [userId, jid];
        if (before) {
            conds.push('timestamp < ?');
            params.push(Number(before));
        }
        const rows = await query(
            `SELECT * FROM wa_messages WHERE ${conds.join(' AND ')} ORDER BY timestamp DESC, id DESC LIMIT ${lim}`,
            params
        );
        return rows.reverse().map(formatMessage);
    },

    /** Current DB clock in ms; clients pass it back as `since` on their next poll. */
    dbNowMs: async () => {
        const rows = await query('SELECT UNIX_TIMESTAMP(NOW(3)) AS t');
        return Math.floor(Number(rows[0].t) * 1000);
    },

    /** New messages AND old ones that changed (deleted / edited / media saved) since `sinceMs`. */
    listUpdatedSince: async (userId, jid, sinceMs) => {
        const rows = await query(
            `SELECT * FROM wa_messages WHERE user_id = ? AND chat_jid = ? AND updated_at >= FROM_UNIXTIME(?)
             ORDER BY timestamp ASC, id ASC LIMIT 500`,
            [userId, jid, Number(sinceMs) / 1000]
        );
        return rows.map(formatMessage);
    },

    listDeleted: async (userId, { limit = 100 } = {}) => {
        const lim = Math.min(Math.max(parseInt(limit, 10) || 100, 1), 500);
        const rows = await query(
            `SELECT m.*, c.name AS chat_name FROM wa_messages m
             LEFT JOIN wa_chats c ON c.user_id = m.user_id AND c.jid = m.chat_jid
             WHERE m.user_id = ? AND m.is_deleted = 1 ORDER BY m.deleted_at DESC LIMIT ${lim}`,
            [userId]
        );
        return rows.map(formatMessage);
    },

    resetUnread: async (userId, jid) => {
        await query(`UPDATE wa_chats SET unread_count = 0 WHERE user_id = ? AND jid = ?`, [userId, jid]);
    },
};

module.exports = WhatsappArchiveModel;
