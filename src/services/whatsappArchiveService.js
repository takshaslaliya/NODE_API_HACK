/**
 * WhatsApp archive ("WhatsApp Dual" style mirror).
 *
 * Listens on a user's linked Baileys socket and stores every chat, group and
 * message — including images, voice notes, videos, documents and stickers —
 * in MySQL + on disk. Nothing is ever removed:
 *   • "Delete for everyone"  → row kept, flagged is_deleted = 1
 *   • Edited messages        → original text kept, new text in edited_text
 *   • "Delete for me" / clear chat on the phone → ignored
 * Media of live messages is downloaded immediately, so it stays viewable even
 * if the sender deletes it a second later.
 */
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const pino = require('pino');
const {
    downloadMediaMessage,
    getContentType,
    normalizeMessageContent,
    jidNormalizedUser,
    BufferJSON,
    proto,
    WAMessageStubType,
} = require('baileys');
const Archive = require('../models/whatsappArchiveModel');

const MEDIA_DIR = path.join(__dirname, '../../wa_media');
if (!fs.existsSync(MEDIA_DIR)) fs.mkdirSync(MEDIA_DIR, { recursive: true });

const silentLogger = pino({ level: 'silent' });
const REVOKE = proto.Message.ProtocolMessage.Type.REVOKE;
const MESSAGE_EDIT = proto.Message.ProtocolMessage.Type.MESSAGE_EDIT;

const MEDIA_TYPES = new Set(['image', 'video', 'audio', 'voice', 'document', 'sticker']);

// Per-user caches: contact names and group subjects
const contactNames = new Map(); // `${userId}|${jid}` -> name
const groupNames = new Map();   // `${userId}|${jid}` -> subject
// Message ids sent from the app whose media we write ourselves (skip re-download)
const locallySavedMedia = new Set();

// ─── Small helpers ─────────────────────────────────────────

const safeName = (s) => String(s || '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 100);

function shouldSkipJid(jid) {
    return !jid || jid.endsWith('@broadcast') || jid.endsWith('@newsletter');
}

function toMs(ts) {
    if (!ts) return Date.now();
    const n = typeof ts === 'object' && typeof ts.toNumber === 'function' ? ts.toNumber() : Number(ts);
    if (!n) return Date.now();
    return n < 1e12 ? n * 1000 : n;
}

const EXT_BY_MIME = {
    'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif',
    'video/mp4': '.mp4', 'video/3gpp': '.3gp', 'video/quicktime': '.mov',
    'audio/ogg': '.ogg', 'audio/mpeg': '.mp3', 'audio/mp4': '.m4a', 'audio/aac': '.aac', 'audio/amr': '.amr',
    'application/pdf': '.pdf',
};

/** Mobile uploads often arrive as application/octet-stream — infer from the extension. */
function guessMime(mime, fileName) {
    const m = String(mime || '').toLowerCase();
    if (m && m !== 'application/octet-stream') return m;
    const ext = path.extname(String(fileName || '')).toLowerCase();
    const found = Object.entries(EXT_BY_MIME).find(([, e]) => e === ext);
    if (found) return found[0];
    const extra = { '.jpeg': 'image/jpeg', '.heic': 'image/heic', '.mkv': 'video/x-matroska', '.webm': 'video/webm', '.opus': 'audio/ogg', '.wav': 'audio/wav' };
    return extra[ext] || 'application/octet-stream';
}

function extFor(mime, fileName) {
    const base = String(mime || '').split(';')[0].trim().toLowerCase();
    if (EXT_BY_MIME[base]) return EXT_BY_MIME[base];
    const fromName = fileName ? path.extname(String(fileName)).toLowerCase() : '';
    if (/^\.[a-z0-9]{1,8}$/.test(fromName)) return fromName;
    return '.bin';
}

/** Turn @lid / device-suffixed jids into one stable jid per person. */
async function resolveJid(socket, jid, altJid) {
    if (!jid) return null;
    let out = jid;
    if (out.endsWith('@lid')) {
        if (altJid && altJid.endsWith('@s.whatsapp.net')) {
            out = altJid;
        } else {
            try {
                const pn = await socket?.signalRepository?.lidMapping?.getPNForLID(out);
                if (pn) out = pn;
            } catch (_) { /* keep lid */ }
        }
    }
    try { return jidNormalizedUser(out) || out; } catch (_) { return out; }
}

function textOf(content) {
    if (!content) return '';
    return (
        content.conversation ||
        content.extendedTextMessage?.text ||
        content.imageMessage?.caption ||
        content.videoMessage?.caption ||
        content.documentMessage?.caption ||
        ''
    );
}

/** Parse a WhatsApp message into the fields we store. Returns null for things we don't archive. */
function parseContent(rawMessage) {
    const content = normalizeMessageContent(rawMessage);
    if (!content) return null;
    const kind = getContentType(content);
    if (!kind) return null;
    const body = content[kind] || {};
    const out = { kind, type: 'text', text: '', mediaMime: null, fileName: null, quotedText: null };

    switch (kind) {
        case 'conversation':
            out.text = content.conversation;
            break;
        case 'extendedTextMessage':
            out.text = body.text;
            break;
        case 'imageMessage':
            Object.assign(out, { type: 'image', text: body.caption, mediaMime: body.mimetype || 'image/jpeg' });
            break;
        case 'videoMessage':
            Object.assign(out, { type: 'video', text: body.caption, mediaMime: body.mimetype || 'video/mp4' });
            break;
        case 'audioMessage':
            Object.assign(out, { type: body.ptt ? 'voice' : 'audio', mediaMime: body.mimetype || 'audio/ogg' });
            break;
        case 'documentMessage':
            Object.assign(out, {
                type: 'document', text: body.caption, mediaMime: body.mimetype || 'application/octet-stream',
                fileName: body.fileName || body.title || 'document',
            });
            break;
        case 'stickerMessage':
            Object.assign(out, { type: 'sticker', mediaMime: body.mimetype || 'image/webp' });
            break;
        case 'contactMessage':
            Object.assign(out, { type: 'contact', text: `👤 ${body.displayName || 'Contact'}\n${body.vcard || ''}`.trim() });
            break;
        case 'contactsArrayMessage':
            Object.assign(out, {
                type: 'contact',
                text: (body.contacts || []).map((c) => `👤 ${c.displayName}`).join('\n'),
            });
            break;
        case 'locationMessage':
        case 'liveLocationMessage':
            Object.assign(out, {
                type: 'location',
                text: `📍 ${body.name ? body.name + ' — ' : ''}https://maps.google.com/?q=${body.degreesLatitude},${body.degreesLongitude}`,
            });
            break;
        case 'pollCreationMessage':
        case 'pollCreationMessageV2':
        case 'pollCreationMessageV3':
            Object.assign(out, {
                type: 'poll',
                text: `📊 ${body.name}\n${(body.options || []).map((o) => '• ' + o.optionName).join('\n')}`,
            });
            break;
        case 'protocolMessage':
        case 'reactionMessage':
        case 'pollUpdateMessage':
        case 'senderKeyDistributionMessage':
        case 'messageContextInfo':
            return { kind, skip: true, content };
        default:
            Object.assign(out, { type: 'other', text: `[${kind.replace(/Message$/, '')}]` });
    }

    const quoted = body?.contextInfo?.quotedMessage;
    if (quoted) {
        const q = parseContent(quoted);
        if (q && !q.skip) out.quotedText = q.text || `[${q.type}]`;
    }
    out.text = out.text ? String(out.text) : '';
    out.content = content;
    return out;
}

function previewOf(parsed) {
    const icons = { image: '📷 Photo', video: '🎥 Video', audio: '🎵 Audio', voice: '🎤 Voice message', document: '📄 Document', sticker: '🏷️ Sticker' };
    if (MEDIA_TYPES.has(parsed.type)) {
        const label = parsed.type === 'document' && parsed.fileName ? `📄 ${parsed.fileName}` : icons[parsed.type];
        return (parsed.text ? `${label}: ${parsed.text}` : label).slice(0, 250);
    }
    return String(parsed.text || '').slice(0, 250);
}

// ─── Media download queue (max 3 at a time) ───────────────

const queue = [];
let running = 0;
function enqueue(task) {
    return new Promise((resolve, reject) => {
        queue.push({ task, resolve, reject });
        drain();
    });
}
function drain() {
    while (running < 3 && queue.length) {
        const { task, resolve, reject } = queue.shift();
        running++;
        task().then(resolve, reject).finally(() => { running--; drain(); });
    }
}

async function downloadAndSave(socket, userId, waMsg, waMessageId, mime, fileName) {
    const dir = path.join(MEDIA_DIR, safeName(userId));
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const fname = `${safeName(waMessageId)}${extFor(mime, fileName)}`;
    const full = path.join(dir, fname);
    try {
        const stream = await downloadMediaMessage(
            waMsg,
            'stream',
            {},
            { logger: silentLogger, reuploadRequest: socket ? socket.updateMediaMessage : undefined }
        );
        await pipeline(stream, fs.createWriteStream(full));
        await Archive.setMediaResult(userId, waMessageId, { file: `${safeName(userId)}/${fname}`, status: 'saved' });
        return full;
    } catch (err) {
        try { if (fs.existsSync(full)) fs.unlinkSync(full); } catch (_) { }
        await Archive.setMediaResult(userId, waMessageId, { status: 'failed' }).catch(() => { });
        throw err;
    }
}

// ─── Core: store one incoming/outgoing message ────────────

async function chatNameFor(socket, userId, chatJid, isGroup) {
    const key = `${userId}|${chatJid}`;
    if (isGroup) {
        if (groupNames.has(key)) return groupNames.get(key);
        try {
            const meta = await socket.groupMetadata(chatJid);
            if (meta?.subject) {
                groupNames.set(key, meta.subject);
                return meta.subject;
            }
        } catch (_) { }
        return null;
    }
    return contactNames.get(key) || null;
}

async function handleProtocol(userId, content) {
    const pm = content?.protocolMessage;
    if (!pm || !pm.key?.id) return;
    if (pm.type === REVOKE) {
        const flagged = await Archive.markDeleted(userId, pm.key.id);
        if (flagged) console.log(`🛡️ [WA archive] Kept message ${pm.key.id} that was deleted for everyone (user ${userId})`);
    } else if (pm.type === MESSAGE_EDIT && pm.editedMessage) {
        const edited = parseContent(pm.editedMessage);
        if (edited && !edited.skip) await Archive.markEdited(userId, pm.key.id, edited.text || '');
    }
}

async function storeMessage(socket, userId, waMsg, { live = false, countUnread = false } = {}) {
    const key = waMsg?.key;
    if (!key?.id) return;
    if (waMsg.messageStubType === WAMessageStubType.REVOKE) {
        await Archive.markDeleted(userId, key.id);
        if (!waMsg.message) return;
    }
    if (!waMsg.message) return;
    if (shouldSkipJid(key.remoteJid)) return;

    const parsed = parseContent(waMsg.message);
    if (!parsed) return;
    if (parsed.skip) {
        if (parsed.kind === 'protocolMessage') await handleProtocol(userId, parsed.content);
        return;
    }

    const chatJid = await resolveJid(socket, key.remoteJid, key.remoteJidAlt);
    if (!chatJid) return;
    const isGroup = chatJid.endsWith('@g.us');
    const fromMe = !!key.fromMe;

    let senderJid = null;
    let senderName = null;
    if (fromMe) {
        senderName = 'You';
    } else if (isGroup) {
        senderJid = await resolveJid(socket, key.participant, key.participantAlt);
        senderName = contactNames.get(`${userId}|${senderJid}`) || waMsg.pushName || (senderJid ? '+' + senderJid.split('@')[0] : null);
    } else {
        senderJid = chatJid;
        senderName = contactNames.get(`${userId}|${chatJid}`) || waMsg.pushName || null;
    }

    const timestamp = toMs(waMsg.messageTimestamp);
    const isMedia = MEDIA_TYPES.has(parsed.type);

    const inserted = await Archive.insertMessage({
        userId,
        chatJid,
        waMessageId: key.id,
        fromMe,
        senderJid,
        senderName,
        type: parsed.type,
        text: parsed.text,
        quotedText: parsed.quotedText,
        mediaMime: parsed.mediaMime,
        fileName: parsed.fileName,
        mediaStatus: isMedia ? 'pending' : 'none',
        timestamp,
        raw: isMedia ? JSON.stringify(waMsg, BufferJSON.replacer) : null,
    });
    if (!inserted) return;

    const chatName = await chatNameFor(socket, userId, chatJid, isGroup);
    await Archive.upsertChat({
        userId,
        jid: chatJid,
        name: chatName,
        isGroup,
        lastMessageAt: timestamp,
        preview: (isGroup && !fromMe && senderName ? `${senderName}: ` : '') + previewOf(parsed),
        incrementUnread: countUnread && !fromMe,
    });
    if (!isGroup && !fromMe && waMsg.pushName) {
        await Archive.setChatNameIfEmpty(userId, chatJid, waMsg.pushName);
    }

    // Live media is saved right away so it survives "delete for everyone".
    if (isMedia && live && !locallySavedMedia.has(key.id)) {
        enqueue(() => downloadAndSave(socket, userId, waMsg, key.id, parsed.mediaMime, parsed.fileName))
            .catch((e) => console.error(`⚠️ [WA archive] Media download failed for ${key.id}:`, e.message));
    }
}

// ─── Public API ────────────────────────────────────────────

const WhatsappArchiveService = {
    MEDIA_DIR,

    /**
     * Wire archive listeners onto a Baileys socket.
     * @param isCurrent  () => boolean — false once this socket has been replaced
     */
    attach(socket, userId, isCurrent = () => true) {
        const ready = Archive.ensureSchema().catch((e) => {
            console.error('⚠️ [WA archive] Could not create archive tables:', e.message);
        });
        const run = (label, fn) => async (payload) => {
            if (!isCurrent()) return;
            try {
                await ready;
                await Archive.ensureSchema();
                await fn(payload);
            } catch (e) {
                console.error(`⚠️ [WA archive] ${label} failed:`, e.message);
            }
        };

        socket.ev.on('messages.upsert', run('messages.upsert', async ({ messages, type }) => {
            for (const m of messages || []) {
                try {
                    await storeMessage(socket, userId, m, { live: true, countUnread: type === 'notify' });
                } catch (e) {
                    console.error('⚠️ [WA archive] store failed:', e.message);
                }
            }
        }));

        // Revokes / edits can also arrive as message updates
        socket.ev.on('messages.update', run('messages.update', async (updates) => {
            for (const { key, update } of updates || []) {
                if (!key?.id || !update) continue;
                if (update.message?.protocolMessage) {
                    await handleProtocol(userId, update.message);
                    continue;
                }
                if (update.messageStubType === WAMessageStubType.REVOKE) {
                    await Archive.markDeleted(userId, key.id);
                    continue;
                }
                const edited = update.message?.editedMessage?.message || update.message?.editedMessage;
                if (edited) {
                    const parsed = parseContent(edited);
                    if (parsed?.skip && parsed.kind === 'protocolMessage') {
                        await handleProtocol(userId, parsed.content);
                    } else if (parsed && !parsed.skip) {
                        await Archive.markEdited(userId, key.id, parsed.text || '');
                    }
                }
            }
        }));
        // NOTE: 'messages.delete' (delete for me / clear chat) is intentionally not handled.

        // Initial + on-demand history sync from the phone
        socket.ev.on('messaging-history.set', run('history', async ({ chats = [], contacts = [], messages = [] }) => {
            for (const c of contacts) await rememberContact(socket, userId, c);
            for (const c of chats) {
                if (shouldSkipJid(c.id)) continue;
                const jid = await resolveJid(socket, c.id, c.pnJid);
                const isGroup = jid.endsWith('@g.us');
                const name = c.name || (isGroup ? null : contactNames.get(`${userId}|${jid}`)) || null;
                if (isGroup && c.name) groupNames.set(`${userId}|${jid}`, c.name);
                await Archive.upsertChat({
                    userId, jid, name, isGroup,
                    lastMessageAt: c.conversationTimestamp ? toMs(c.conversationTimestamp) : 0,
                });
            }
            for (const m of messages) {
                try {
                    await storeMessage(socket, userId, m, { live: false });
                } catch (err) {
                    console.warn('WhatsApp history save failed', err.code || err.name);
                }
            }
            if (messages.length) console.log(`📚 [WA archive] Synced ${messages.length} history messages for user ${userId}`);
        }));

        socket.ev.on('contacts.upsert', run('contacts.upsert', async (list) => {
            for (const c of list || []) await rememberContact(socket, userId, c);
        }));
        socket.ev.on('contacts.update', run('contacts.update', async (list) => {
            for (const c of list || []) await rememberContact(socket, userId, c);
        }));

        socket.ev.on('groups.upsert', run('groups.upsert', async (list) => {
            for (const g of list || []) await rememberGroup(userId, g);
        }));
        socket.ev.on('groups.update', run('groups.update', async (list) => {
            for (const g of list || []) await rememberGroup(userId, g);
        }));

        // Load every group the account is in once connected
        socket.ev.on('connection.update', run('connection.update', async ({ connection }) => {
            if (connection !== 'open') return;
            const groups = await socket.groupFetchAllParticipating();
            for (const g of Object.values(groups || {})) await rememberGroup(userId, g);
        }));
    },

    /** Send text and/or a file to a chat from the app, archiving it immediately. */
    async send(socket, userId, jid, { text = '', file = null, voice = false }) {
        await Archive.ensureSchema();
        const messageId = '3EB0' + crypto.randomBytes(9).toString('hex').toUpperCase();
        let content;
        if (file) {
            const mime = guessMime(file.mimetype, file.originalname);
            file.mimetype = mime;
            if (mime.startsWith('image/')) content = { image: file.buffer, caption: text || undefined, mimetype: mime };
            else if (mime.startsWith('video/')) content = { video: file.buffer, caption: text || undefined, mimetype: mime };
            else if (mime.startsWith('audio/')) content = { audio: file.buffer, mimetype: voice ? 'audio/ogg; codecs=opus' : mime, ptt: !!voice };
            else content = { document: file.buffer, mimetype: mime, fileName: file.originalname || 'file', caption: text || undefined };
            locallySavedMedia.add(messageId);
            setTimeout(() => locallySavedMedia.delete(messageId), 10 * 60 * 1000).unref?.();
        } else {
            if (!String(text).trim()) {
                const err = new Error('Message text is required.');
                err.statusCode = 400;
                throw err;
            }
            content = { text: String(text) };
        }

        const sent = await socket.sendMessage(jid, content, { messageId });
        if (sent) {
            await storeMessage(socket, userId, sent, { live: false });
            if (file) {
                const dir = path.join(MEDIA_DIR, safeName(userId));
                if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
                const fname = `${safeName(sent.key.id)}${extFor(file.mimetype, file.originalname)}`;
                fs.writeFileSync(path.join(dir, fname), file.buffer);
                await Archive.setMediaResult(userId, sent.key.id, { file: `${safeName(userId)}/${fname}`, status: 'saved' });
            }
        }
        const row = sent ? await Archive.getMessageByWaId(userId, sent.key.id) : null;
        return row ? row.id : null;
    },

    /**
     * Absolute path of a message's media, downloading it now if it was never fetched
     * (e.g. media from history sync). Returns null if it can't be obtained.
     */
    async ensureMediaFile(socket, userId, row) {
        if (!row || row.media_status === 'none') return null;
        if (row.media_file) {
            const full = path.join(MEDIA_DIR, row.media_file);
            if (full.startsWith(MEDIA_DIR) && fs.existsSync(full)) return full;
        }
        if (!row.raw) return null;
        const waMsg = JSON.parse(row.raw, BufferJSON.reviver);
        return enqueue(() => downloadAndSave(socket, userId, waMsg, row.wa_message_id, row.media_mime, row.file_name));
    },
};

async function rememberContact(socket, userId, c) {
    if (!c?.id) return;
    const jid = await resolveJid(socket, c.id, c.phoneNumber || c.jid);
    if (!jid || jid.endsWith('@g.us')) return;
    const saved = c.name || c.verifiedName;
    const name = saved || c.notify;
    if (!name) return;
    contactNames.set(`${userId}|${jid}`, name);
    // Only update chats that already exist — don't create empty chats for the whole address book.
    if (saved) {
        await Archive.setChatNameIfExists(userId, jid, saved);
    } else {
        await Archive.setChatNameIfEmpty(userId, jid, name);
    }
}

async function rememberGroup(userId, g) {
    if (!g?.id || !g.subject) return;
    groupNames.set(`${userId}|${g.id}`, g.subject);
    await Archive.setChatName(userId, g.id, g.subject, true);
}

module.exports = WhatsappArchiveService;
