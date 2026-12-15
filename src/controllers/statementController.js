const StatementService = require('../services/statementService');
const WhatsAppService = require('../services/whatsappService');
const { normalizePhone } = require('../utils/phoneUtils');

// GET /api/statement/pdf?months=6 — download the statement PDF
const downloadPdf = async (req, res) => {
    try {
        const { buffer, fileName } = await StatementService.buildPdf(req.user.id, req.query.months);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
        return res.send(buffer);
    } catch (error) {
        if (!error.statusCode) console.error('Error building statement:', error);
        return res.status(error.statusCode || 500).json({ success: false, message: error.statusCode ? error.message : 'Could not build the statement.' });
    }
};

// POST /api/statement/send-whatsapp { phone_number, months } — send the PDF on WhatsApp
const sendWhatsApp = async (req, res) => {
    try {
        const phone = normalizePhone(req.body.phone_number);
        if (phone.length < 10 || phone.length > 15) {
            return res.status(400).json({ success: false, message: 'Enter a valid WhatsApp number.' });
        }
        const wa = WhatsAppService.getStatus(req.user.id);
        if (wa.status !== 'connected') {
            return res.status(400).json({ success: false, message: 'Please connect your WhatsApp from the profile section first.' });
        }
        const { buffer, fileName, months } = await StatementService.buildPdf(req.user.id, req.body.months);
        await WhatsAppService.sendMessage(
            req.user.id,
            phone,
            `📄 SplitEase statement for the last ${months} month${months === 1 ? '' : 's'}.`,
            { buffer, mimetype: 'application/pdf', fileName }
        );
        return res.status(200).json({ success: true, message: `Statement sent to +${phone} on WhatsApp.` });
    } catch (error) {
        if (!error.statusCode) console.error('Error sending statement:', error);
        return res.status(error.statusCode || 500).json({ success: false, message: error.message || 'Could not send the statement.' });
    }
};

module.exports = { downloadPdf, sendWhatsApp };
