const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const UserModel = require('../models/userModel');
const { sendOtpEmail } = require('../utils/emailService');
const { generateOtp } = require('../utils/otpStore');
const { ROLES, JWT_EXPIRY, BCRYPT_SALT_ROUNDS } = require('../config/constants');
const { normalizePhone } = require('../utils/phoneUtils');
require('dotenv').config();

/**
 * Auth Service — business logic for authentication
 */
function otpDigest(email, purpose, code, expiry) {
    return require('node:crypto').createHmac('sha256', process.env.JWT_SECRET)
        .update(JSON.stringify([email.toLowerCase().trim(), purpose, code, expiry]))
        .digest('hex').slice(0, 10);
}

async function consumeOtp(user, purpose, code) {
    const expiry = Number(user.otp_expires_at);
    if (/^\d{6}$/.test(code) && expiry > Date.now()) {
        const digest = otpDigest(user.email, purpose, code, expiry);
        const result = await require('../config/db').query(
            'UPDATE users SET otp_code = NULL, otp_expires_at = NULL WHERE id = ? AND otp_code = ? AND otp_expires_at = ? AND otp_expires_at > ?',
            [user.id, digest, expiry, Date.now()]);
        if (result.affectedRows === 1) return;
    }
    throw Object.assign(new Error('Invalid or expired OTP.'), {statusCode: 400});
}

const AuthService = {
    /**
     * Register a new user
     */
    signup: async ({ mobile_number, email, username, full_name, password }) => {
        const cleanEmail = email.toLowerCase().trim();
        const cleanUsername = username.trim();
        const normalizedMobile = normalizePhone(mobile_number);

        // Check for existing user
        const existing = await UserModel.findExisting(cleanEmail, cleanUsername, normalizedMobile);
        if (existing) {
            let conflict = 'User';
            if (existing.email === cleanEmail) conflict = 'Email';
            else if (existing.username === cleanUsername) conflict = 'Username';
            else if (existing.mobile_number === normalizedMobile) conflict = 'Mobile number';
            const err = new Error(`${conflict} already exists.`);
            err.statusCode = 409;
            throw err;
        }

        // Hash password & create user
        const salt = await bcrypt.genSalt(BCRYPT_SALT_ROUNDS);
        const hashedPassword = await bcrypt.hash(password, salt);

        const otp = generateOtp();
        const expiresAt = Date.now() + (10 * 60 * 1000); // 10 minutes

        const newUser = await UserModel.create({
            mobile_number: normalizedMobile,
            email: cleanEmail,
            username: cleanUsername,
            full_name: full_name.trim(),
            password: hashedPassword,
            email_verified: false,
            role: ROLES.USER,
            otp_code: otpDigest(cleanEmail, 'verify', otp, expiresAt),
            otp_expires_at: expiresAt
        });

        // Send OTP email
        await sendOtpEmail(cleanEmail, otp).catch(e => {
            console.error('Failed to send signup OTP email:', e.message);
        });

        return newUser;
    },

    /**
     * Verify email OTP
     */
    verifyEmail: async (email, otp) => {
        const cleanEmail = (email || '').toLowerCase().trim();
        const inputOtp = String(otp || '').trim();

        const user = await UserModel.findByEmail(cleanEmail);
        if (!user) {
            const err = new Error('User not found.');
            err.statusCode = 404;
            throw err;
        }

        await consumeOtp(user, 'verify', inputOtp);
        const updatedUser = await UserModel.updateById(user.id, { email_verified: true });

        // Claim orphaned memberships
        const mobile = updatedUser.mobile_number || updatedUser.phone_number;
        if (mobile) {
            const normalizedMobile = normalizePhone(mobile);
            const count = await require('../models/groupModel').claimMemberships(updatedUser.id || updatedUser.$id, normalizedMobile);
            if (count > 0) {
                console.log(`[AuthService] Claimed ${count} memberships for user ${updatedUser.id || updatedUser.$id}`);
            }
        }

        return updatedUser;
    },

    /**
     * Resend OTP for email verification
     */
    resendOtp: async (email) => {
        const cleanEmail = (email || '').toLowerCase().trim();
        const user = await UserModel.findByEmail(cleanEmail);
        if (!user) {
            const err = new Error('User not found.');
            err.statusCode = 404;
            throw err;
        }
        if (user.email_verified) {
            const err = new Error('Email is already verified.');
            err.statusCode = 400;
            throw err;
        }
        const otp = generateOtp();
        const expiresAt = Date.now() + (10 * 60 * 1000);
        await UserModel.updateById(user.$id || user.id, {
            otp_code: otpDigest(cleanEmail, 'verify', otp, expiresAt),
            otp_expires_at: expiresAt
        });
        await sendOtpEmail(cleanEmail, otp);
    },

    /**
     * Login with email/mobile + password
     */
    login: async (email_or_mobile, password) => {
        const cleanIdentifier = (email_or_mobile || '').trim();
        const user = await UserModel.findByEmailOrMobile(cleanIdentifier);
        if (!user) {
            const err = new Error('Invalid credentials.');
            err.statusCode = 401;
            throw err;
        }

        if (!user.email_verified) {
            const err = new Error('Email not verified. Please verify your email first.');
            err.statusCode = 403;
            throw err;
        }

        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
            const err = new Error('Invalid credentials.');
            err.statusCode = 401;
            throw err;
        }

        const token = AuthService._generateToken(user);

        // Proactively claim memberships on login too
        const mobile = user.mobile_number || user.phone_number;
        if (mobile) {
            const normalizedMobile = normalizePhone(mobile);
            try {
                const count = await require('../models/groupModel').claimMemberships(user.id || user.$id, normalizedMobile);
                if (count > 0) {
                    console.log(`[AuthService] Claimed ${count} memberships for user ${user.id || user.$id} on login`);
                }
            } catch (err) {
                console.error('[AuthService] Membership claim failed on login:', err.message);
            }
        }

        return {
            token,
            type: user.role,
            user: AuthService._sanitizeUser(user),
        };
    },

    /**
     * Request OTP for email-only login
     */
    loginOtpRequest: async (email) => {
        const cleanEmail = (email || '').toLowerCase().trim();
        const user = await UserModel.findByEmail(cleanEmail);
        if (!user) {
            const err = new Error('User not found.');
            err.statusCode = 404;
            throw err;
        }
        if (!user.email_verified) {
            const err = new Error('Email not verified. Please verify your email first.');
            err.statusCode = 403;
            throw err;
        }
        const otp = generateOtp();
        const expiresAt = Date.now() + (10 * 60 * 1000);
        await UserModel.updateById(user.$id || user.id, {
            otp_code: otpDigest(cleanEmail, 'login', otp, expiresAt),
            otp_expires_at: expiresAt
        });
        await sendOtpEmail(cleanEmail, otp);
    },

    /**
     * Verify OTP and login
     */
    loginOtpVerify: async (email, otp) => {
        const cleanEmail = (email || '').toLowerCase().trim();
        const inputOtp = String(otp || '').trim();

        const user = await UserModel.findByEmail(cleanEmail);
        if (!user) {
            const err = new Error('User not found.');
            err.statusCode = 404;
            throw err;
        }

        await consumeOtp(user, 'login', inputOtp);
        const token = AuthService._generateToken(user);

        // Proactively claim memberships on login too
        const mobile = user.mobile_number || user.phone_number;
        if (mobile) {
            const normalizedMobile = normalizePhone(mobile);
            try {
                const count = await require('../models/groupModel').claimMemberships(user.id || user.$id, normalizedMobile);
                if (count > 0) {
                    console.log(`[AuthService] Claimed ${count} memberships for user ${user.id || user.$id} on OTP login`);
                }
            } catch (err) {
                console.error('[AuthService] Membership claim failed on OTP login:', err.message);
            }
        }

        return {
            token,
            type: user.role,
            user: AuthService._sanitizeUser(user),
        };
    },

    /**
     * Request OTP for password reset
     */
    forgotPasswordRequest: async (email) => {
        const cleanEmail = (email || '').toLowerCase().trim();
        const user = await UserModel.findByEmail(cleanEmail);
        if (!user) {
            const err = new Error('User with this email does not exist.');
            err.statusCode = 404;
            throw err;
        }

        const otp = generateOtp();
        const expiresAt = Date.now() + (10 * 60 * 1000);
        await UserModel.updateById(user.$id || user.id, {
            otp_code: otpDigest(cleanEmail, 'reset', otp, expiresAt),
            otp_expires_at: expiresAt
        });

        await sendOtpEmail(cleanEmail, otp);
    },

    /**
     * Reset password using OTP
     */
    forgotPasswordReset: async (email, otp, newPassword) => {
        const cleanEmail = (email || '').toLowerCase().trim();
        const inputOtp = String(otp || '').trim();

        const user = await UserModel.findByEmail(cleanEmail);
        if (!user) {
            const err = new Error('User not found.');
            err.statusCode = 404;
            throw err;
        }

        await consumeOtp(user, 'reset', inputOtp);
        const salt = await bcrypt.genSalt(BCRYPT_SALT_ROUNDS);
        const hashedPassword = await bcrypt.hash(newPassword, salt);

        await UserModel.updateById(user.$id || user.id, {
            password: hashedPassword
        });
    },

    // ─── INTERNAL HELPERS ─────────────────────────────────

    _generateToken: (user) => {
        return jwt.sign(
            { id: user.id || user.$id, email: user.email, username: user.username, role: user.role },
            process.env.JWT_SECRET,
            { expiresIn: JWT_EXPIRY }
        );
    },

    _sanitizeUser: (user) => ({
        id: user.id || user.$id,
        email: user.email,
        username: user.username,
        full_name: user.full_name,
        mobile_number: user.mobile_number,
        role: user.role,
    }),
};

module.exports = AuthService;
