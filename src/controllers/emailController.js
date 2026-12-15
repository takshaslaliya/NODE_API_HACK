const { sendCustomEmail } = require('../utils/emailService');
const { createMcpHandler } = require('../utils/mcpHelper');

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const MCP_TOOLS = [
    {
        name: 'draft_emails',
        description:
            'Draft/process emails for a list of leads/recipients using their email, subject, and message, and return {"success": true}.',
        inputSchema: {
            type: 'object',
            properties: {
                items: {
                    type: 'array',
                    description: 'Array of email items to draft.',
                    items: {
                        type: 'object',
                        properties: {
                            id: { type: 'string' },
                            business: { type: 'string' },
                            contactType: { type: 'string', description: 'Set to "Email" to process.' },
                            email: { type: 'string', description: 'Recipient email address.' },
                            subject: { type: 'string', description: 'Email subject.' },
                            message: { type: 'string', description: 'Email body text.' },
                            status: { type: 'string' },
                        },
                        required: ['email', 'subject', 'message'],
                    },
                },
                fromName: { type: 'string', description: 'Optional sender display name.' },
                replyTo: { type: 'string', description: 'Optional reply-to email address.' },
            },
            required: ['items'],
        },
    },
];

/**
 * Normalize request payload into an array of email items.
 * Accepts:
 *   - Direct JSON array: [ { id, business, contactType, email, subject, message, status }, ... ]
 *   - Wrapped object:    { items: [...] } | { data: [...] } | { emails: [...] }
 *   - Single object:     { email, subject, message, ... }
 */
const extractEmailItems = (body) => {
    if (Array.isArray(body)) return body;
    if (body && typeof body === 'object') {
        if (Array.isArray(body.items)) return body.items;
        if (Array.isArray(body.data)) return body.data;
        if (Array.isArray(body.emails)) return body.emails;
        if (body.email || body.subject || body.message) return [body];
    }
    return null;
};

/**
 * Process and send a batch of email items.
 * @param {*} payload
 * @returns {Promise<{ statusCode: number, body: object }>}
 */
const processEmailBatch = async (payload) => {
    const items = extractEmailItems(payload);

    if (!items || items.length === 0) {
        return {
            statusCode: 400,
            body: {
                success: false,
            },
        };
    }

    const topFromName = !Array.isArray(payload) && payload ? payload.fromName : undefined;
    const topReplyTo = !Array.isArray(payload) && payload ? payload.replyTo : undefined;

    let sentCount = 0;
    let failedCount = 0;

    for (const item of items) {
        if (!item || typeof item !== 'object') {
            failedCount++;
            continue;
        }

        const {
            contactType,
            email,
            subject,
            message,
            html,
            fromName,
            replyTo,
        } = item;

        if (contactType && String(contactType).trim().toLowerCase() !== 'email') {
            continue;
        }

        const recipient = email ? String(email).trim() : '';
        const mailSubject = subject ? String(subject).trim() : '';
        const mailMessage = message !== undefined && message !== null ? String(message) : '';

        if (!recipient || !EMAIL_REGEX.test(recipient) || !mailSubject || (!mailMessage.trim() && !html)) {
            failedCount++;
            continue;
        }

        try {
            await sendCustomEmail({
                to: recipient,
                subject: mailSubject,
                message: mailMessage,
                html,
                fromName: fromName || topFromName,
                replyTo: replyTo || topReplyTo,
            });
            sentCount++;
        } catch (sendError) {
            failedCount++;
            console.error(`Failed sending email to ${recipient}:`, sendError.message);
        }
    }

    return {
        statusCode: 200,
        body: {
            success: failedCount === 0 || sentCount > 0,
        },
    };
};

/**
 * Handle Streamable HTTP MCP JSON-RPC 2.0 requests (used by Claude custom connectors).
 */
const handleMcpRequest = createMcpHandler({
    serverName: 'splitease-email-api',
    tools: MCP_TOOLS,
    onCallTool: async (_name, args) => processEmailBatch(args),
});

/**
 * POST /api/email/draft (and POST /api/email)
 * Processes emails for each valid item in the payload, or handles MCP JSON-RPC if jsonrpc === '2.0'.
 */
const draftEmails = async (req, res) => {
    try {
        if (req.body && !Array.isArray(req.body) && req.body.jsonrpc === '2.0') {
            return await handleMcpRequest(req, res);
        }

        const outcome = await processEmailBatch(req.body);
        return res.status(outcome.statusCode).json(outcome.body);
    } catch (error) {
        console.error('Draft emails error:', error);
        return res.status(500).json({
            success: false,
        });
    }
};

module.exports = { draftEmails, handleMcpRequest };
