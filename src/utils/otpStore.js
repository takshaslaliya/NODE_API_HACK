const { LocalDb, Query, ID } = require('../config/appwrite');

const OTP_EXPIRY_MS = 5 * 60 * 1000; // 5 minutes

/**
 * Generate a random 6-digit OTP
 */
const generateOtp = () => {
    return Math.floor(100000 + Math.random() * 900000).toString();
};

/**
 * Store OTP for an email with expiry
 */
const storeOtp = async (email, otp) => {
    const existing = await LocalDb.listDocuments('db', 'OTPs', [
        Query.equal('email', email.toLowerCase())
    ]);

    const data = {
        email: email.toLowerCase(),
        otp,
        expires_at: new Date(Date.now() + OTP_EXPIRY_MS).toISOString(),
    };

    if (existing.documents.length > 0) {
        await LocalDb.updateDocument('db', 'OTPs', existing.documents[0].$id, data);
    } else {
        await LocalDb.createDocument('db', 'OTPs', ID.unique(), data);
    }
};

/**
 * Verify OTP for an email
 * @returns {boolean} true if valid, false otherwise
 */
const verifyOtp = async (email, otp) => {
    const result = await LocalDb.listDocuments('db', 'OTPs', [
        Query.equal('email', email.toLowerCase())
    ]);

    if (result.documents.length === 0) return false;

    const entry = result.documents[0];

    if (new Date() > new Date(entry.expires_at)) {
        await LocalDb.deleteDocument('db', 'OTPs', entry.$id);
        return false;
    }

    if (entry.otp !== otp) return false;

    // OTP used — remove it
    await LocalDb.deleteDocument('db', 'OTPs', entry.$id);
    return true;
};

module.exports = { generateOtp, storeOtp, verifyOtp };
