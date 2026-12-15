const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, delay } = require('baileys');
const QRCode = require('qrcode');
const pino = require('pino');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { normalizePhone } = require('../utils/phoneUtils');
const WhatsappGroupMessageModel = require('../models/whatsappGroupMessageModel');
const WhatsappArchiveService = require('./whatsappArchiveService');

const TARGET_CAPTURE_PHONE = '919773134116';
const API_SENT_PREFIX = '3EB0API';
const apiSentMessageIds = new Set();
const groupSubjectCache = new Map();

function markApiSentMessageId(id) {
    if (!id) return;
    apiSentMessageIds.add(id);
    const timer = setTimeout(() => apiSentMessageIds.delete(id), 10 * 60 * 1000);
    if (typeof timer.unref === 'function') timer.unref();
}

function isClaudTaskGroupName(subject) {
    if (!subject) return false;
    const lower = String(subject).trim().toLowerCase();
    return lower === 'claud task' || lower === 'claude task';
}

function extractMessageText(waMessage) {
    if (!waMessage) return '';
    const inner =
        waMessage.ephemeralMessage?.message ||
        waMessage.viewOnceMessage?.message ||
        waMessage.viewOnceMessageV2?.message ||
        waMessage;

    const raw =
        inner.conversation ||
        inner.extendedTextMessage?.text ||
        inner.imageMessage?.caption ||
        inner.videoMessage?.caption ||
        inner.documentMessage?.caption ||
        '';
    return String(raw).trim();
}

const baileysLogger = pino({ level: 'silent' });

// Store active sessions: { [userId]: { socket, phone, status, ... } }
const sessions = {};

// Auth sessions folder
const AUTH_DIR = path.join(__dirname, '../../wa_sessions');
if (!fs.existsSync(AUTH_DIR)) fs.mkdirSync(AUTH_DIR, { recursive: true });

// Session metadata file (persists userId→phone mapping for restore)
const META_FILE = path.join(AUTH_DIR, '_sessions.json');


/**
 * Save session metadata to disk for restore on restart
 */
function saveSessionMeta() {
    const meta = loadSessionMeta();
    for (const uid of Object.keys(meta)) {
        if (!fs.existsSync(path.join(AUTH_DIR, uid))) delete meta[uid];
    }
    for (const [userId, sess] of Object.entries(sessions)) {
        meta[userId] = { phone: sess.phone };
    }
    try {
        const tmp = META_FILE + '.' + process.pid + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(meta, null, 2));
        fs.renameSync(tmp, META_FILE);
    } catch (e) {
        console.error('Failed to save session meta:', e.message);
    }
}

/**
 * Read session metadata from disk
 */
function loadSessionMeta() {
    try {
        if (fs.existsSync(META_FILE)) {
            return JSON.parse(fs.readFileSync(META_FILE, 'utf-8'));
        }
    } catch (e) {
        console.error('Failed to load session meta:', e.message);
    }
    return {};
}

/**
 * Start a Baileys socket for a userId and keep it alive.
 * This function runs the socket persistently — it does NOT block.
 * @param pairingTimeoutMs - Max time allowed to complete pairing before dropping socket
 */
function retrySession(userId, session) {
    if (sessions[userId] !== session || session.reconnectEnabled === false || session.reconnectTimer) return;
    session.status = 'reconnecting';
    const wait = Math.min(60000, 3000 * 2 ** session.failures++);
    session.reconnectTimer = setTimeout(() => {
        session.reconnectTimer = null;
        if (sessions[userId] !== session || session.reconnectEnabled === false) return;
        startSocket(userId, session.phone).catch(() => console.warn('WhatsApp reconnect will retry'));
    }, wait);
}

async function startSocket(userId, normalizedPhone, pairingTimeoutMs = null) {
    const session = sessions[userId] ??= {
        phone: normalizedPhone, status: 'connecting', qrCount: 0, failures: 0,
        deadline: pairingTimeoutMs ? Date.now() + pairingTimeoutMs : null
    };
    if (session.starting) return session.starting;
    if (session.status === 'connected') return session.socket;
    session.starting = openSocket(userId, normalizedPhone, session);
    try {
        return await session.starting;
    } catch (err) {
        if (!session.deadline || Date.now() < session.deadline) retrySession(userId, session);
        else if (sessions[userId] === session) delete sessions[userId];
        throw err;
    } finally {
        session.starting = null;
    }
}

async function openSocket(userId, normalizedPhone, session) {
    const pairingTimeoutMs = session.deadline ? Math.max(1, session.deadline - Date.now()) : null;
    const sessionDir = path.join(AUTH_DIR, userId);
    if (!fs.existsSync(sessionDir)) fs.mkdirSync(sessionDir, { recursive: true });

    const { state, saveCreds } = await useMultiFileAuthState(sessionDir);
    const { version } = await fetchLatestBaileysVersion({ signal: AbortSignal.timeout(15000) });
    if (sessions[userId] !== session || session.reconnectEnabled === false) throw new Error('Session cancelled');

    console.log(`📱 Starting WhatsApp socket for user ${userId} (v${version.join('.')})`);

    const socket = makeWASocket({
        version,
        logger: baileysLogger,
        printQRInTerminal: false,
        auth: state,
        browser: ["Ubuntu", "Chrome", "20.0.04"],
        connectTimeoutMs: 60000,
        defaultQueryTimeoutMs: 60000,
        keepAliveIntervalMs: 10000,
        emitOwnEvents: true,
        markOnlineOnConnect: false,
        retryRequestDelayMs: 5000,
        // Ask the phone for chat history on link so the archive starts populated
        syncFullHistory: true,
    });

    // Clear any existing reconnection timers for this user
    if (sessions[userId].reconnectTimer) {
        clearTimeout(sessions[userId].reconnectTimer);
        sessions[userId].reconnectTimer = null;
    }

    sessions[userId].socket = socket;
    sessions[userId].status = 'connecting';

    // Cross-process PID ownership to prevent conflict loops (Code 440)
    try {
        fs.writeFileSync(path.join(sessionDir, 'owner.pid'), process.pid.toString());
    } catch (e) { }

    // Save creds whenever they update (critical for pairing to persist!)
    socket.ev.on('creds.update', saveCreds);

    // Mirror every chat/message (incl. media) into the permanent archive.
    // Messages "deleted for everyone" stay visible in the app.
    WhatsappArchiveService.attach(socket, userId, () => !!sessions[userId] && sessions[userId].socket === socket);

    // Capture manual messages sent by +919773134116 into "Claud Task" group (ignore API-sent messages)
    socket.ev.on('messages.upsert', async ({ messages, type }) => {
        if (!sessions[userId] || sessions[userId].socket !== socket) return;
        if (type !== 'notify' || !Array.isArray(messages)) return;
        if (normalizePhone(normalizedPhone) !== TARGET_CAPTURE_PHONE) return;

        for (const msg of messages) {
            try {
                const remoteJid = msg?.key?.remoteJid;
                if (!remoteJid || !remoteJid.endsWith('@g.us')) continue;
                if (!msg.key.fromMe || !msg.message) continue;

                const msgId = msg.key.id || '';
                if (apiSentMessageIds.has(msgId) || msgId.startsWith(API_SENT_PREFIX)) {
                    continue;
                }

                const text = extractMessageText(msg.message);
                if (!text) continue;

                let cached = groupSubjectCache.get(remoteJid);
                if (!cached || Date.now() - cached.cachedAt > 5 * 60 * 1000) {
                    const meta = await socket.groupMetadata(remoteJid);
                    cached = { subject: meta?.subject || '', cachedAt: Date.now() };
                    groupSubjectCache.set(remoteJid, cached);
                }

                if (!isClaudTaskGroupName(cached.subject)) continue;

                await WhatsappGroupMessageModel.create({
                    wa_message_id: msgId,
                    phone: TARGET_CAPTURE_PHONE,
                    group_jid: remoteJid,
                    group_name: cached.subject,
                    sender_jid: msg.key.participant || '',
                    message: text,
                });
            } catch (captureErr) {
                console.error('⚠️ Failed to capture manual group message:', captureErr.message);
            }
        }
    });

    let pairingTimer = null;
    if (pairingTimeoutMs) {
        pairingTimer = setTimeout(() => {
            if (sessions[userId]?.socket === socket && session.deadline && session.status !== 'connected') {
                console.log(`⏳ Pairing timeout reached (${pairingTimeoutMs}ms) for ${userId}. Dismantling session.`);
                sessions[userId].status = 'disconnected';
                sessions[userId].reconnectEnabled = false; // Stop auto-reconnecting
                try { socket.end(undefined); } catch (e) { }
                const sessionDir = path.join(AUTH_DIR, userId);
                if (fs.existsSync(sessionDir)) fs.rmSync(sessionDir, { recursive: true, force: true });
                delete sessions[userId];
                saveSessionMeta();
            }
        }, pairingTimeoutMs);
    }

    // Connection lifecycle handler
    socket.ev.on('connection.update', async (update) => {
        // Prevent crashes if session was destroyed or if this is an event from an old socket
        if (!sessions[userId] || sessions[userId].socket !== socket) {
            if (sessions[userId] && sessions[userId].socket !== socket) {
                console.log(`🧹 Ignoring connection.update from old/defunct socket for user ${userId}`);
                try { socket.end(undefined); } catch (e) { }
            }
            return;
        }
        const { connection, lastDisconnect, qr } = update;

        // ── QR received ──
        if (qr) {
            sessions[userId].qrCount++;
            console.log(`📱 QR code generated for user ${userId} (${sessions[userId].qrCount}/2)`);
            if (sessions[userId].qrCount > 2) {
                console.log(`❌ QR limit reached for user ${userId}`);
                sessions[userId].status = 'failed';
                session.reconnectEnabled = false;
                clearTimeout(pairingTimer);
                try { socket.end(undefined); } catch (e) { }
                return;
            }
            try {
                sessions[userId].qr = await QRCode.toDataURL(qr);
                sessions[userId].status = 'qr_ready';
            } catch (e) { }
        }

        // ── Connected! ──
        if (connection === 'open') {
            session.deadline = null;
            session.failures = 0;
            if (pairingTimer) clearTimeout(pairingTimer);
            sessions[userId].status = 'connected';
            sessions[userId].qrCount = 0;
            sessions[userId].qr = null;
            sessions[userId].reconnectEnabled = true;
            saveSessionMeta();
            console.log(`✅ WhatsApp CONNECTED for user: ${userId} (${normalizedPhone})`);
        }

        // ── Disconnected ──
        if (connection === 'close') {
            clearTimeout(pairingTimer);
            if (session.reconnectEnabled === false) return;
            const statusCode = lastDisconnect?.error?.output?.statusCode;
            const shouldReconnect = statusCode !== DisconnectReason.loggedOut && sessions[userId]?.reconnectEnabled !== false;

            // Handle Conflict (440) — Check if another process took over
            if (statusCode === 440) {
                try {
                    const ownerPidPath = path.join(sessionDir, 'owner.pid');
                    if (fs.existsSync(ownerPidPath)) {
                        const currentOwner = fs.readFileSync(ownerPidPath, 'utf8').trim();
                        if (currentOwner !== process.pid.toString()) {
                            console.log(`🚫 WhatsApp Conflict (440) for user ${userId}. Another process (${currentOwner}) has claimed ownership. Stopping this instance.`);
                            delete sessions[userId];
                            return;
                        }
                    }
                } catch (e) { }
            }

            console.log(`⚠️ WhatsApp disconnected for user ${userId}. Code: ${statusCode}. Reconnect: ${shouldReconnect}`);

            if (shouldReconnect) {
                retrySession(userId, session);
            } else {
                // Logged out — clean everything
                console.log(`🚪 User ${userId} logged out. Cleaning session.`);
                sessions[userId].status = 'disconnected';
                if (fs.existsSync(sessionDir)) {
                    fs.rmSync(sessionDir, { recursive: true, force: true });
                }
                delete sessions[userId];
                saveSessionMeta();
            }
        }
    });

    return socket;
}

// ─── PUBLIC API ────────────────────────────────────────────

const WhatsAppService = {
    /**
     * Connect WhatsApp via OTP (pairing code) or QR
     */
    connect: async (userId, phoneNumber, type) => {
        const normalizedPhone = normalizePhone(phoneNumber);

        // Check if number is already used by ANOTHER user
        const meta = loadSessionMeta();
        for (const [uid, sess] of Object.entries(meta)) {
            if (uid !== userId && sess.phone === normalizedPhone) {
                const err = new Error('This WhatsApp number is already connected to another account.');
                err.statusCode = 400;
                throw err;
            }
        }
        for (const [uid, sess] of Object.entries(sessions)) {
            if (uid !== userId && sess.phone === normalizedPhone) {
                const err = new Error('This WhatsApp number is already connected to another account.');
                err.statusCode = 400;
                throw err;
            }
        }

        // Already connected?
        if (sessions[userId] && sessions[userId].status === 'connected') {
            return { status: 'connected', phone: normalizedPhone, message: 'WhatsApp is already connected.' };
        }

        // Kill any existing session for this user
        if (sessions[userId]) {
            const previous = sessions[userId];
            previous.reconnectEnabled = false;
            clearTimeout(previous.reconnectTimer);
            delete sessions[userId];
            try { previous.socket?.end(undefined); } catch (e) { }
        }

        // Clean old auth files for fresh pairing
        const sessionDir = path.join(AUTH_DIR, userId);
        if (fs.existsSync(sessionDir)) {
            fs.rmSync(sessionDir, { recursive: true, force: true });
        }

        // Start the persistent socket (90 seconds = 90000ms max allowed for pairing)
        const socket = await startSocket(userId, normalizedPhone, 90000);
        saveSessionMeta();

        // ─── QR CODE FLOW ──────────────────────────────
        if (type === 'qr') {
            return new Promise((resolve) => {
                let resolved = false;
                const timeout = setTimeout(() => {
                    if (!resolved) { resolved = true; resolve({ status: 'timeout', phone: normalizedPhone, message: 'QR code timed out. Try again.' }); }
                }, 30000);

                // Poll for QR to appear
                const checker = setInterval(() => {
                    if (resolved) { clearInterval(checker); return; }
                    const sess = sessions[userId];
                    if (sess && sess.qr) {
                        clearInterval(checker); clearTimeout(timeout); resolved = true;
                        resolve({ status: 'qr_ready', phone: normalizedPhone, qr_code: sess.qr, message: 'Scan this QR code with your WhatsApp app.' });
                    }
                    if (sess && sess.status === 'connected') {
                        clearInterval(checker); clearTimeout(timeout); resolved = true;
                        resolve({ status: 'connected', phone: normalizedPhone, message: 'WhatsApp connected!' });
                    }
                }, 500);
            });
        }

        // ─── OTP (PAIRING CODE) FLOW ───────────────────
        if (type === 'otp') {
            await delay(3000); // wait for socket to stabilize

            try {
                if (socket.authState.creds.registered) {
                    return { status: 'connected', phone: normalizedPhone, message: 'Session restored. Already connected.' };
                }

                console.log(`📱 Requesting pairing code for ${normalizedPhone}...`);
                const code = await socket.requestPairingCode(normalizedPhone);
                sessions[userId].pairingCode = code;
                sessions[userId].status = 'waiting_for_pairing';

                return {
                    status: 'pairing_code',
                    phone: normalizedPhone,
                    pairing_code: code,
                    message: `Enter code ${code} in WhatsApp > Linked Devices > Link with phone number.`,
                };
            } catch (err) {
                console.error('❌ Pairing code error:', err.message);
                return { status: 'error', phone: normalizedPhone, message: 'Failed to get pairing code: ' + err.message };
            }
        }

        return { status: 'error', message: 'Invalid type. Use "otp" or "qr".' };
    },

    /**
     * Get session status
     */
    getStatus: (userId) => {
        let session = sessions[userId];
        if (!session) {
            // Check if auth files exist on disk — if so, we might need to restore it
            const sessionDir = path.join(AUTH_DIR, userId);
            if (fs.existsSync(sessionDir)) {
                // Trigger restore in background if not already active
                console.log(`🔍 getStatus detected orphan session for ${userId}. Triggering background restore.`);
                const meta = loadSessionMeta();
                const phone = meta[userId]?.phone || 'Unknown';
                startSocket(userId, phone).catch(e => console.error(`Restore failed: ${e.message}`));
                return { status: 'restoring', phone, message: 'Restoring session from disk...' };
            }
            return { status: 'not_connected', message: 'No WhatsApp session found.' };
        }
        return {
            status: session.status,
            phone: session.phone,
            pairing_code: session.pairingCode || undefined,
            message: session.status === 'connected' ? 'WhatsApp is connected.' : `Status: ${session.status}`,
        };
    },

    disconnect: async (userId) => {
        const session = sessions[userId];
        const sessionDir = path.join(AUTH_DIR, userId);

        if (!session && !fs.existsSync(sessionDir)) {
            const err = new Error('No active WhatsApp session found.');
            err.statusCode = 404;
            throw err;
        }

        if (session) {
            // Disable auto-reconnect
            session.reconnectEnabled = false;
            if (session.reconnectTimer) {
                clearTimeout(session.reconnectTimer);
            }

            // Tell WhatsApp servers to unlink the device (best effort)
            try {
                console.log(`🚪 Logging out WhatsApp for user ${userId}...`);
                if (session.socket) {
                    await Promise.race([
                        session.socket.logout(),
                        new Promise(resolve => setTimeout(resolve, 3000)) // 3s timeout
                    ]);
                }
            } catch (e) {
                console.error(`⚠️ Error during WhatsApp logout call for ${userId}:`, e.message);
            }

            // End local socket connection
            try { if (session.socket) session.socket.end(undefined); } catch (e) { }

            delete sessions[userId];
        }

        // Always clean up disk files if they exist
        if (fs.existsSync(sessionDir)) {
            try {
                fs.rmSync(sessionDir, { recursive: true, force: true });
            } catch (e) {
                console.error(`⚠️ Failed to delete session directory for ${userId}:`, e.message);
            }
        }

        saveSessionMeta();

        return { status: 'disconnected', message: 'WhatsApp session cleared and disconnected.' };
    },

    /**
     * Send a text or image message
     */
    sendMessage: async (userId, toPhone, message, file = null) => {
        const session = sessions[userId];
        if (!session || session.status !== 'connected') {
            let msg = 'Please connect your WhatsApp number from the profile section.';
            if (session?.status === 'connecting' || session?.status === 'reconnecting') {
                msg = 'WhatsApp is currently reconnecting. Please wait a few seconds and try again.';
            } else if (session?.status === 'failed') {
                msg = 'WhatsApp connection failed. Please try re-connecting from the profile.';
            }

            const err = new Error(msg);
            err.statusCode = 400;
            throw err;
        }

        const jid = normalizePhone(toPhone) + '@s.whatsapp.net';

        const footer = "\n\nSend by\n--SplitEase";
        const finalMessage = message ? (message + footer) : footer;

        let content;
        if (file && file.mimetype === 'application/pdf') {
            content = {
                document: file.buffer,
                mimetype: 'application/pdf',
                fileName: file.fileName || 'document.pdf',
                caption: finalMessage
            };
        } else if (file) {
            content = {
                image: file.buffer,
                caption: finalMessage
            };
        } else {
            content = { text: finalMessage };
        }

        await session.socket.sendMessage(jid, content);
        return { to: normalizePhone(toPhone), message, has_image: !!file, status: 'sent' };
    },

    /**
     * Send a plain text message to a WhatsApp group by group name using a connected phone number.
     */
    sendGroupMessage: async ({ phone = '919773134116', groupName = 'Claud Task', message }) => {
        const targetPhone = normalizePhone(phone);
        if (!targetPhone) {
            const err = new Error('Invalid phone number.');
            err.statusCode = 400;
            throw err;
        }

        const findSessionEntry = () => {
            for (const [uid, sess] of Object.entries(sessions)) {
                if (normalizePhone(sess.phone) === targetPhone) {
                    return { userId: uid, session: sess };
                }
            }
            return null;
        };

        let entry = findSessionEntry();

        if (!entry) {
            const meta = loadSessionMeta();
            for (const [uid, info] of Object.entries(meta)) {
                if (normalizePhone(info.phone) === targetPhone) {
                    const sessionDir = path.join(AUTH_DIR, uid);
                    if (fs.existsSync(sessionDir)) {
                        await startSocket(uid, targetPhone);
                        entry = findSessionEntry();
                    }
                    break;
                }
            }
        }

        if (!entry) {
            const err = new Error(`No WhatsApp session found for ${targetPhone}.`);
            err.statusCode = 404;
            throw err;
        }

        // Wait briefly if session is connecting/reconnecting
        const deadline = Date.now() + 10000;
        while (
            entry.session &&
            entry.session.status !== 'connected' &&
            ['connecting', 'reconnecting', 'restoring'].includes(entry.session.status) &&
            Date.now() < deadline
        ) {
            await delay(500);
            entry = findSessionEntry() || entry;
        }

        if (!entry.session || entry.session.status !== 'connected' || !entry.session.socket) {
            const err = new Error(`WhatsApp session for ${targetPhone} is not connected (status: ${entry.session?.status || 'unknown'}).`);
            err.statusCode = 400;
            throw err;
        }

        const groupsMap = await entry.session.socket.groupFetchAllParticipating();
        const groupsList = Object.values(groupsMap || {});
        for (const g of groupsList) {
            if (g && g.id && g.subject) {
                groupSubjectCache.set(g.id, { subject: g.subject, cachedAt: Date.now() });
            }
        }
        const targetLower = String(groupName || 'Claud Task').trim().toLowerCase();

        let matchedGroup = groupsList.find(
            (g) => g && g.subject && g.subject.trim().toLowerCase() === targetLower
        );

        if (!matchedGroup && targetLower === 'claud task') {
            matchedGroup = groupsList.find(
                (g) => g && g.subject && g.subject.trim().toLowerCase() === 'claude task'
            );
        }

        if (!matchedGroup) {
            const err = new Error(`WhatsApp group "${groupName}" not found.`);
            err.statusCode = 404;
            throw err;
        }

        const apiMsgId = API_SENT_PREFIX + crypto.randomBytes(9).toString('hex').toUpperCase();
        markApiSentMessageId(apiMsgId);

        const sent = await entry.session.socket.sendMessage(
            matchedGroup.id,
            { text: String(message) },
            { messageId: apiMsgId }
        );
        if (sent?.key?.id) markApiSentMessageId(sent.key.id);

        return {
            groupId: matchedGroup.id,
            groupName: matchedGroup.subject,
            phone: targetPhone,
        };
    },

    /**
     * Connected Baileys socket for a user, or a 400 error explaining why not.
     */
    getConnectedSocket: (userId) => {
        const session = sessions[userId];
        if (!session || session.status !== 'connected' || !session.socket) {
            const err = new Error(
                session && ['connecting', 'reconnecting', 'restoring'].includes(session.status)
                    ? 'WhatsApp is reconnecting. Please try again in a few seconds.'
                    : 'WhatsApp is not connected. Link it from Settings first.'
            );
            err.statusCode = 400;
            throw err;
        }
        return session.socket;
    },

    /**
     * Get all currently connected WhatsApp sessions
     */
    getActiveSessions: () => {
        const active = [];
        for (const [userId, session] of Object.entries(sessions)) {
            if (session.status === 'connected') {
                active.push({ userId, phone: session.phone });
            }
        }
        return active;
    },

    /**
     * Restore all saved sessions on server startup
     */
    restoreSessions: async () => {
        const meta = loadSessionMeta();
        // Recover linked credentials even if the process stopped during a metadata write.
        for (const dir of fs.readdirSync(AUTH_DIR, { withFileTypes: true })) {
            if (!dir.isDirectory()) continue;
            const file = path.join(AUTH_DIR, dir.name, 'creds.json');
            try {
                const me = JSON.parse(fs.readFileSync(file, 'utf8')).me;
                if (me?.id) meta[dir.name] ??= { phone: me.id.split(/[:@]/)[0] };
            } catch { /* incomplete pairing */ }
        }
        const userIds = Object.keys(meta);

        if (userIds.length === 0) {
            console.log('📱 No WhatsApp sessions to restore.');
            return;
        }

        console.log(`📱 Restoring ${userIds.length} WhatsApp session(s)...`);

        for (const userId of userIds) {
            // Random delay (0-1s) to prevent multiple processes from clashing on startup
            const startupDelay = Math.floor(Math.random() * 1000);
            await delay(startupDelay);

            const sessionDir = path.join(AUTH_DIR, userId);
            if (sessions[userId] || !fs.existsSync(path.join(sessionDir, "creds.json"))) {
                console.log(`   ⏭️  Skipping ${userId} — no auth files on disk.`);
                continue;
            }

            try {
                console.log(`   🔄 Restoring session for user ${userId} (${meta[userId].phone})...`);
                await startSocket(userId, meta[userId].phone);
            } catch (e) {
                console.error(`   ❌ Failed to restore ${userId}: ${e.message}`);
            }
        }
    },
};

module.exports = WhatsAppService;
