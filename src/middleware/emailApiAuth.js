const crypto = require('crypto');
const jwt = require('jsonwebtoken');
require('dotenv').config();

/**
 * Constant-time token comparison to avoid timing side-channels.
 * @param {string} provided
 * @param {string} expected
 */
const safeCompare = (provided, expected) => {
    const a = Buffer.from(String(provided));
    const b = Buffer.from(String(expected));
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
};

/**
 * Middleware to authenticate requests using the static EMAIL_API_TOKEN
 * (via Authorization: Bearer <token>, x-api-token header, or ?token= query)
 * or a valid JWT Bearer token.
 */
const emailApiAuth = (req, res, next) => {
    const authHeader = req.headers.authorization;
    let token = null;

    if (authHeader && authHeader.startsWith('Bearer ')) {
        token = authHeader.slice(7).trim();
    } else if (authHeader) {
        token = authHeader.trim();
    } else if (req.headers['x-api-token']) {
        token = String(req.headers['x-api-token']).trim();
    } else if (req.headers['x-api-key']) {
        token = String(req.headers['x-api-key']).trim();
    } else if (req.query && req.query.token) {
        token = String(req.query.token).trim();
    }

    if (!token) {
        return res.status(401).json({
            success: false,
            message: 'Access denied. API token is required.',
        });
    }

    const configuredToken = process.env.EMAIL_API_TOKEN;
    if (configuredToken && safeCompare(token, configuredToken)) {
        req.apiAuth = { type: 'api_token' };
        return next();
    }

    try {
        const secret = process.env.JWT_SECRET;
        const decoded = jwt.verify(token, secret);
        req.user = decoded;
        req.apiAuth = { type: 'jwt' };
        return next();
    } catch (_) {
        return res.status(401).json({
            success: false,
            message: 'Invalid or expired API token.',
        });
    }
};

module.exports = emailApiAuth;
