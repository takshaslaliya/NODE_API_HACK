const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth');
const emailApiAuth = require('../middleware/emailApiAuth');
const {
    connect,
    getStatus,
    disconnect,
    sendPaymentRequest,
    sendGroupMessage,
    getGroupMessages,
    handleWhatsAppMcpRequest,
} = require('../controllers/whatsappController');
const chat = require('../controllers/whatsappChatController');
const multer = require('multer');
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 64 * 1024 * 1024 } });

// API-token / JWT protected endpoints for WhatsApp group messaging & Claude MCP
router.post('/group-message', emailApiAuth, sendGroupMessage);
router.get('/group-messages', emailApiAuth, getGroupMessages);
router.post('/group-messages', emailApiAuth, getGroupMessages);
router.post('/mcp', emailApiAuth, handleWhatsAppMcpRequest);
router.get('/mcp', emailApiAuth, (req, res) => {
    res.set('Allow', 'POST').status(405).json({ success: false });
});
router.delete('/mcp', emailApiAuth, (req, res) => res.status(204).end());

// All remaining WhatsApp routes require user JWT authentication
router.use(authMiddleware);

// POST /api/whatsapp/connect — Connect WhatsApp (otp or qr)
router.post('/connect', connect);

// GET /api/whatsapp/status — Check connection status
router.get('/status', getStatus);

// POST /api/whatsapp/disconnect — Disconnect session
router.post('/disconnect', disconnect);



// POST /api/whatsapp/send-payment — Send payment request with QR
router.post('/send-payment', sendPaymentRequest);

// ─── WhatsApp chats section (archived mirror of the linked account) ───
router.get('/chats', chat.listChats);
router.get('/chats/:jid/messages', chat.listMessages);
router.get('/chats/:jid/updates', chat.listUpdates);
router.post('/chats/:jid/send', upload.single('file'), chat.sendToChat);
router.post('/new-chat', chat.startChat);
router.get('/deleted', chat.listDeleted);
router.get('/media/:id', chat.getMedia);



module.exports = router;
