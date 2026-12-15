const WhatsAppService = require('../services/whatsappService');
const UserService = require('../services/userService');
const QRCode = require('qrcode');
const { createMcpHandler } = require('../utils/mcpHelper');
const WhatsappGroupMessageModel = require('../models/whatsappGroupMessageModel');
const { normalizePhone } = require('../utils/phoneUtils');

const WHATSAPP_MCP_TOOLS = [
    {
        name: 'whatsapp_group_message',
        description:
            'Send a WhatsApp message to the "Claud Task" group using the connected WhatsApp number (+919773134116), and return {"success": true} or {"success": false}.',
        inputSchema: {
            type: 'object',
            properties: {
                message: { type: 'string', description: 'The message text to send to the WhatsApp group.' },
                groupName: { type: 'string', description: 'Optional target group name (defaults to "Claud Task").' },
                phone: { type: 'string', description: 'Optional connected WhatsApp phone (defaults to "919773134116").' },
            },
            required: ['message'],
        },
    },
    {
        name: 'get_claud_task_messages',
        description:
            'Retrieve manually sent messages saved from the "Claud Task" WhatsApp group. Marks returned messages as "message send" unless peek is true (unsent messages have status "message not send").',
        inputSchema: {
            type: 'object',
            properties: {
                all: { type: 'boolean', description: 'If true, return all stored messages instead of only unsent ones.' },
                peek: { type: 'boolean', description: 'If true, do not update status from "message not send" to "message send".' },
                groupName: { type: 'string', description: 'Optional group name filter (defaults to "Claud Task").' },
                phone: { type: 'string', description: 'Optional connected WhatsApp phone (defaults to "919773134116").' },
            },
        },
    },
];

// ─── CONNECT WHATSAPP ────────────────────────────────────
const connect = async (req, res) => {
    try {
        const { phone_number, type } = req.body;
        if (!phone_number) {
            return res.status(400).json({ success: false, message: 'phone_number is required.' });
        }
        if (!type || !['otp', 'qr'].includes(type)) {
            return res.status(400).json({ success: false, message: 'type is required. Must be "otp" or "qr".' });
        }

        const result = await WhatsAppService.connect(req.user.id, phone_number, type);
        return res.status(200).json({ success: true, data: result });
    } catch (error) {
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

// ─── GET STATUS ──────────────────────────────────────────
const getStatus = async (req, res) => {
    try {
        const result = WhatsAppService.getStatus(req.user.id);
        return res.status(200).json({ success: true, data: result });
    } catch (error) {
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

// ─── DISCONNECT ──────────────────────────────────────────
const disconnect = async (req, res) => {
    try {
        const result = await WhatsAppService.disconnect(req.user.id);
        return res.status(200).json({ success: true, data: result });
    } catch (error) {
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};



// ─── SEND PAYMENT REQUEST (BULK) ────────────────────────
const sendPaymentRequest = async (req, res) => {
    try {
        const { requests, message } = req.body;
        // include_qr: attach the UPI payment QR image. Defaults to true so older
        // app versions (which never send this flag) keep their behaviour.
        const includeQr = req.body.include_qr !== false && req.body.include_qr !== 'false';

        if (!requests || !Array.isArray(requests) || requests.length === 0 || !message) {
            return res.status(400).json({ success: false, message: 'A requests array and a base message are required.' });
        }

        // 0. Check WhatsApp Connection early
        const waStatus = WhatsAppService.getStatus(req.user.id);
        if (waStatus.status !== 'connected') {
            return res.status(400).json({
                success: false,
                message: waStatus.status === 'connecting' || waStatus.status === 'reconnecting'
                    ? 'WhatsApp is currently reconnecting. Please wait a few seconds and try again.'
                    : 'Please connect your WhatsApp number from the profile section first.'
            });
        }

        // 1. Get sender's UPI ID and Name
        const sender = await UserService.getProfile(req.user.id);
        if (includeQr && !sender.upi_id) {
            return res.status(400).json({ success: false, message: 'You must set a UPI ID in your profile before requesting payments.' });
        }

        const senderName = encodeURIComponent(sender.full_name || sender.username);

        // 2. Process all requests concurrently
        const UserModel = require('../models/userModel');
        const GroupModel = require('../models/groupModel');

        const sendPromises = requests.map(async (reqItem) => {
            const {
                phone_number,
                to,
                name,
                amount,
                creditor_phone, 
                upi_id: customUpi,
                creditor_name: customCreditor,
                split_list,
                group_id // Support passing group_id for automated statements
            } = reqItem;

            const targetPhone = phone_number || to;
            if (!targetPhone || !amount) return { phone_number: targetPhone, success: false, error: 'Missing phone_number or amount' };

            try {
                let targetUpi = (customUpi && customUpi.trim()) ? customUpi : '';
                let targetName = (customCreditor && customCreditor.trim()) ? customCreditor : '';

                // If creditor_phone is provided, look up the user's UPI and Name
                if (creditor_phone) {
                    const creditorUser = await UserModel.findByMobileNumber(creditor_phone);
                    if (creditorUser && creditorUser.upi_id) {
                        targetUpi = targetUpi || creditorUser.upi_id;
                        targetName = targetName || creditorUser.full_name || creditorUser.username;
                    }
                }

                // Fallback to Sender's profile if still nothing
                targetUpi = (targetUpi && targetUpi.trim()) ? targetUpi : (sender.upi_id || '');
                targetName = (targetName && targetName.trim()) ? encodeURIComponent(targetName) : senderName;

                if (includeQr && !targetUpi) return { phone_number: targetPhone, success: false, error: 'No UPI ID found. Please set one in the group or profile.' };

                // Generate UPI URI and QR Code
                // (only when the sender ticked "attach QR")
                let qrBuffer = null;
                if (includeQr) {
                    const upiUri = `upi://pay?pa=${targetUpi}&pn=${targetName}&am=${amount}&cu=INR`;
                    qrBuffer = await QRCode.toBuffer(upiUri);
                }

                // Format Personal Message
                let formattedMessage = message;
                if (name) formattedMessage = formattedMessage.replace(/%name%/g, name);
                formattedMessage = formattedMessage.replace(/%amount%/g, amount);
                const displayCreditor = decodeURIComponent(targetName);
                formattedMessage = formattedMessage.replace(/%creditor%/g, displayCreditor);

                // ─── Automated Split List Generation ───
                let finalSplitList = split_list;
                if ((!split_list || split_list.toLowerCase() === 'statement') && group_id) {
                    try {
                        const members = await GroupModel.getMembers(group_id);
                        if (members && members.length > 0) {
                            finalSplitList = "\n" + members.map(m => {
                                const status = m.is_paid ? "✅" : "⏳";
                                if (!m.is_paid && m.paid_amount > 0) {
                                    return `• ${m.name}: ₹${m.remaining_amount} left (₹${m.paid_amount} of ₹${m.expense_amount} paid) ${status}`;
                                }
                                return `• ${m.name}: ₹${m.expense_amount} ${status}`;
                            }).join("\n");
                        }
                    } catch (e) {
                        console.error(`[WhatsAppController] Failed to fetch members for group ${group_id}:`, e.message);
                    }
                } else if (typeof split_list === 'string' && split_list.includes(',')) {
                    // Prettify comma-separated list from client
                    finalSplitList = "\n" + split_list.split(',').map(s => `• ${s.trim()}`).join("\n");
                }

                if (finalSplitList) {
                    formattedMessage = formattedMessage.replace(/%split_list%/gi, finalSplitList);
                    formattedMessage = formattedMessage.replace(/%splitlist%/gi, finalSplitList); // fallback
                } else {
                    formattedMessage = formattedMessage.replace(/%split_list%/gi, 'General Settlement');
                    formattedMessage = formattedMessage.replace(/%splitlist%/gi, 'General Settlement');
                }

                console.log(`📱 WhatsApp Message Ready for ${targetPhone}:\n${formattedMessage}`);

                // Send Message via WhatsApp
                const fileObj = qrBuffer ? { buffer: qrBuffer, mimetype: 'image/png' } : null;
                await WhatsAppService.sendMessage(req.user.id, targetPhone, formattedMessage, fileObj);

                return { phone_number: targetPhone, success: true };
            } catch (err) {
                return { phone_number: targetPhone, success: false, error: err.message };
            }
        });

        const results = await Promise.all(sendPromises);

        return res.status(200).json({ success: true, message: 'Bulk payment requests processed.', data: results });
    } catch (error) {
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

// ─── SEND GROUP MESSAGE (VIA CONNECTED WHATSAPP NUMBER) ──
const processGroupMessage = async (payload) => {
    try {
        const rawMessage = payload && (payload.message ?? payload.text ?? payload.msg);
        if (rawMessage === undefined || rawMessage === null || !String(rawMessage).trim()) {
            return { statusCode: 400, body: { success: false } };
        }

        const phone = (payload && (payload.phone || payload.from)) || '919773134116';
        const groupName = (payload && (payload.groupName || payload.group_name)) || 'Claud Task';

        await WhatsAppService.sendGroupMessage({
            phone,
            groupName,
            message: String(rawMessage),
        });

        return { statusCode: 200, body: { success: true } };
    } catch (error) {
        console.error('WhatsApp group message error:', error.message);
        return { statusCode: error.statusCode || 500, body: { success: false } };
    }
};

const fetchGroupMessagesOutcome = async (params = {}) => {
    try {
        const phone = normalizePhone(params.phone || '919773134116') || '919773134116';
        const groupName = params.groupName || params.group_name || 'Claud Task';
        const includeAll = params.all === true || params.all === 'true' || params.include_all === true || params.include_all === 'true';
        const peek = params.peek === true || params.peek === 'true';

        const messages = await WhatsappGroupMessageModel.fetchAndMarkSent({
            phone,
            groupName,
            includeAll,
            peek,
        });

        return {
            statusCode: 200,
            body: {
                success: true,
                count: messages.length,
                messages,
            },
        };
    } catch (error) {
        console.error('Fetch WhatsApp group messages error:', error.message);
        return {
            statusCode: error.statusCode || 500,
            body: { success: false, message: error.message },
        };
    }
};

const handleWhatsAppMcpRequest = createMcpHandler({
    serverName: 'splitease-whatsapp-api',
    tools: WHATSAPP_MCP_TOOLS,
    onCallTool: async (name, args) => {
        if (name === 'get_claud_task_messages') {
            return fetchGroupMessagesOutcome(args);
        }
        return processGroupMessage(args);
    },
});

const sendGroupMessage = async (req, res) => {
    if (req.body && !Array.isArray(req.body) && req.body.jsonrpc === '2.0') {
        return handleWhatsAppMcpRequest(req, res);
    }
    const outcome = await processGroupMessage(req.body);
    return res.status(outcome.statusCode).json(outcome.body);
};

const getGroupMessages = async (req, res) => {
    const params = { ...(req.query || {}), ...(req.body && typeof req.body === 'object' ? req.body : {}) };
    const outcome = await fetchGroupMessagesOutcome(params);
    return res.status(outcome.statusCode).json(outcome.body);
};

module.exports = {
    connect,
    getStatus,
    disconnect,
    sendPaymentRequest,
    sendGroupMessage,
    getGroupMessages,
    handleWhatsAppMcpRequest,
};
