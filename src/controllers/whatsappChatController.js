const path = require('path');
const WhatsAppService = require('../services/whatsappService');
const WhatsappArchiveService = require('../services/whatsappArchiveService');
const Archive = require('../models/whatsappArchiveModel');
const { normalizePhone } = require('../utils/phoneUtils');

const JID_RE = /^[0-9A-Za-z._:-]+@(s\.whatsapp\.net|g\.us|lid)$/;

const fail = (res, error) =>
    res.status(error.statusCode || 500).json({ success: false, message: error.message || 'Something went wrong' });

function chatJidFrom(req) {
    const jid = decodeURIComponent(req.params.jid || '');
    if (!JID_RE.test(jid)) {
        const err = new Error('Invalid chat id.');
        err.statusCode = 400;
        throw err;
    }
    return jid;
}

// GET /api/whatsapp/chats?search=&type=groups
const listChats = async (req, res) => {
    try {
        await Archive.ensureSchema();
        const chats = await Archive.listChats(req.user.id, {
            search: String(req.query.search || '').trim(),
            groupsOnly: req.query.type === 'groups',
        });
        return res.json({ success: true, data: { chats, connection: WhatsAppService.getStatus(req.user.id).status } });
    } catch (e) {
        return fail(res, e);
    }
};

// GET /api/whatsapp/chats/:jid/messages?before=<ms>&limit=50
const listMessages = async (req, res) => {
    try {
        await Archive.ensureSchema();
        const jid = chatJidFrom(req);
        const serverTime = await Archive.dbNowMs();
        const messages = await Archive.listMessages(req.user.id, jid, {
            before: req.query.before ? Number(req.query.before) : null,
            limit: req.query.limit,
        });
        if (!req.query.before) await Archive.resetUnread(req.user.id, jid);
        const chat = await Archive.getChat(req.user.id, jid);
        return res.json({ success: true, data: { chat, messages, server_time: serverTime } });
    } catch (e) {
        return fail(res, e);
    }
};

// GET /api/whatsapp/chats/:jid/updates?since=<server_time>
// Returns new messages and any older ones that were deleted/edited/media-saved since.
const listUpdates = async (req, res) => {
    try {
        const jid = chatJidFrom(req);
        const since = Number(req.query.since);
        if (!since) return res.status(400).json({ success: false, message: 'since is required.' });
        const serverTime = await Archive.dbNowMs();
        const messages = await Archive.listUpdatedSince(req.user.id, jid, since);
        if (messages.some((m) => !m.from_me)) await Archive.resetUnread(req.user.id, jid);
        return res.json({ success: true, data: { messages, server_time: serverTime } });
    } catch (e) {
        return fail(res, e);
    }
};

// GET /api/whatsapp/deleted — every message someone deleted for everyone
const listDeleted = async (req, res) => {
    try {
        await Archive.ensureSchema();
        const messages = await Archive.listDeleted(req.user.id, { limit: req.query.limit });
        return res.json({ success: true, data: { messages } });
    } catch (e) {
        return fail(res, e);
    }
};

// POST /api/whatsapp/chats/:jid/send  (JSON {text} or multipart: file, text, voice)
const sendToChat = async (req, res) => {
    try {
        const jid = chatJidFrom(req);
        const socket = WhatsAppService.getConnectedSocket(req.user.id);
        const id = await WhatsappArchiveService.send(socket, req.user.id, jid, {
            text: req.body?.text || '',
            file: req.file || null,
            voice: req.body?.voice === 'true' || req.body?.voice === true,
        });
        return res.json({ success: true, message: 'Sent', data: { id } });
    } catch (e) {
        return fail(res, e);
    }
};

// POST /api/whatsapp/new-chat  {phone, text}  — message a number that has no chat yet
const startChat = async (req, res) => {
    try {
        const phone = normalizePhone(req.body?.phone);
        if (!phone || phone.length < 8) return res.status(400).json({ success: false, message: 'Valid phone number required.' });
        const socket = WhatsAppService.getConnectedSocket(req.user.id);
        const [result] = await socket.onWhatsApp(phone);
        if (!result?.exists) return res.status(404).json({ success: false, message: 'This number is not on WhatsApp.' });
        const jid = `${phone}@s.whatsapp.net`;
        await WhatsappArchiveService.send(socket, req.user.id, jid, { text: req.body?.text || '' });
        return res.json({ success: true, data: { jid } });
    } catch (e) {
        return fail(res, e);
    }
};

// GET /api/whatsapp/media/:id — stream saved media (supports Range for audio/video seeking)
const getMedia = async (req, res) => {
    try {
        const row = await Archive.getMessageRow(req.user.id, Number(req.params.id));
        if (!row || row.media_status === 'none') return res.status(404).json({ success: false, message: 'Media not found.' });

        let socket = null;
        try { socket = WhatsAppService.getConnectedSocket(req.user.id); } catch (_) { }

        let file;
        try {
            file = await WhatsappArchiveService.ensureMediaFile(socket, req.user.id, row);
        } catch (_) {
            file = null;
        }
        if (!file) {
            return res.status(404).json({
                success: false,
                message: 'This media was not saved and is no longer available on WhatsApp servers.',
            });
        }

        const mime = String(row.media_mime || 'application/octet-stream').split(';')[0];
        res.setHeader('Content-Type', mime);
        res.setHeader('Cache-Control', 'private, max-age=86400');
        if (row.file_name) {
            res.setHeader('Content-Disposition', `inline; filename="${String(row.file_name).replace(/["\r\n]/g, '')}"`);
        }
        return res.sendFile(path.resolve(file), { headers: { 'Content-Type': mime } });
    } catch (e) {
        return fail(res, e);
    }
};

module.exports = { listChats, listMessages, listUpdates, listDeleted, sendToChat, startChat, getMedia };
