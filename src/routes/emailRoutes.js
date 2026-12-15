const express = require('express');
const router = express.Router();
const emailApiAuth = require('../middleware/emailApiAuth');
const { draftEmails, handleMcpRequest } = require('../controllers/emailController');

// Require valid API token for all email endpoints
router.use(emailApiAuth);

// Standard REST POST endpoints (also auto-handles MCP JSON-RPC 2.0)
router.post('/', draftEmails);
router.post('/draft', draftEmails);

// Dedicated MCP Streamable HTTP endpoint for Claude Custom Connectors
router.post('/mcp', handleMcpRequest);
router.get('/mcp', (req, res) => {
    res.set('Allow', 'POST').status(405).json({
        success: false,
        message: 'Use POST for MCP Streamable HTTP requests.',
    });
});
router.delete('/mcp', (req, res) => res.status(204).end());

module.exports = router;
