const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth');
const { downloadPdf, sendWhatsApp } = require('../controllers/statementController');

router.use(authMiddleware);

router.get('/pdf', downloadPdf);
router.post('/send-whatsapp', sendWhatsApp);

module.exports = router;
