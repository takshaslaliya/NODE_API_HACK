const express = require('express');
const router = express.Router();
const {
    signup,
    verifyEmailOtp,
    resendOtp,
    login,
    loginOtpRequest,
    loginOtpVerify,
    forgotPasswordRequest,
    forgotPasswordReset,
} = require('../controllers/authController');

// Bound requests by account and operation even behind a shared hosting proxy.
const attempts = new Map();
const windowMs = 10 * 60 * 1000;
setInterval(() => {
    for (const [key, value] of attempts) if (value.until <= Date.now()) attempts.delete(key);
}, windowMs).unref();
router.use((req, res, next) => {
    const account = String(req.body?.email || req.body?.email_or_mobile || '').trim().toLowerCase();
    if (!account || req.method !== 'POST') return next();
    const key = req.path.toLowerCase().replace(/\/+$/, '') + ':' + account.slice(0, 256);
    let entry = attempts.get(key);
    if (!entry || entry.until <= Date.now()) {
        entry = { count: 0, until: Date.now() + windowMs };
        attempts.set(key, entry);
    }
    if (++entry.count > 10) return res.status(429).json({success:false, message:'Too many attempts. Please try again later.'});
    next();
});

// POST /api/auth/signup
router.post('/signup', signup);

// POST /api/auth/verify-otp
router.post('/verify-otp', verifyEmailOtp);

// POST /api/auth/resend-otp
router.post('/resend-otp', resendOtp);

// POST /api/auth/login
router.post('/login', login);

// POST /api/auth/login-otp-request
router.post('/login-otp-request', loginOtpRequest);

// POST /api/auth/login-otp-verify
router.post('/login-otp-verify', loginOtpVerify);

// POST /api/auth/forgot-password/request
router.post('/forgot-password/request', forgotPasswordRequest);

// POST /api/auth/forgot-password/reset
router.post('/forgot-password/reset', forgotPasswordReset);

module.exports = router;
