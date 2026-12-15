const { query } = require('../config/db');
const crypto = require('crypto');

const OTP_EXPIRY_MS = 5 * 60 * 1000; // 5 minutes

function generateId() {
    return crypto.randomBytes(8).toString('hex');
}

/**
 * Generate a random 6-digit OTP
 */
const generateOtp = () => {
    return crypto.randomInt(100000, 1000000).toString();
};

/**
 * Store OTP for an email with expiry
 */
const storeOtp = async (email, otp) => {
    const id = generateId();
    const expiresAt = new Date(Date.now() + OTP_EXPIRY_MS);
    const cleanEmail = email.toLowerCase();

    // Check if exists
    const existing = await query('SELECT id FROM otps WHERE LOWER(email) = LOWER(?) LIMIT 1', [cleanEmail]);

    if (existing.length > 0) {
        await query(
            'UPDATE otps SET otp = ?, expires_at = ? WHERE id = ?',
            [otp, expiresAt, existing[0].id]
        );
    } else {
        await query(
            'INSERT INTO otps (id, email, otp, expires_at) VALUES (?, ?, ?, ?)',
            [id, cleanEmail, otp, expiresAt]
        );
    }
};

/**
 * Verify OTP for an email
 * @returns {boolean} true if valid, false otherwise
 */
const verifyOtp = async (email, otp) => {
    const cleanEmail = email.toLowerCase();
    const rows = await query('SELECT * FROM otps WHERE LOWER(email) = LOWER(?) LIMIT 1', [cleanEmail]);

    if (rows.length === 0) return false;

    const entry = rows[0];

    if (new Date() > new Date(entry.expires_at)) {
        await query('DELETE FROM otps WHERE id = ?', [entry.id]);
        return false;
    }

    if (entry.otp !== otp) return false;

    // OTP used — remove it
    await query('DELETE FROM otps WHERE id = ?', [entry.id]);
    return true;
};

module.exports = { generateOtp, storeOtp, verifyOtp };
