const { query, getPool } = require('../config/db');
const { getSearchVariations } = require('../utils/phoneUtils');
const crypto = require('crypto');

function generateId() {
    return crypto.randomBytes(8).toString('hex');
}

/**
 * User Model — MySQL Database Operations
 */
const UserModel = {
    /**
     * Map database row to standard user object
     */
    _formatUser: (row) => {
        if (!row) return null;
        return {
            id: row.id,
            $id: row.id,
            username: row.username,
            full_name: row.full_name,
            email: row.email,
            mobile_number: row.mobile_number,
            password: row.password,
            upi_id: row.upi_id || '',
            email_verified: Boolean(row.email_verified),
            role: row.role || 'user',
            profile_photo_url: row.profile_photo_url || '',
            profile_photo_delete_url: row.profile_photo_delete_url || '',
            otp_code: row.otp_code || '',
            otp_expires_at: row.otp_expires_at ? Number(row.otp_expires_at) : null,
            created_at: row.created_at,
            $createdAt: row.created_at,
            updated_at: row.updated_at,
            $updatedAt: row.updated_at
        };
    },

    /**
     * Find user by email
     */
    findByEmail: async (email) => {
        const rows = await query(
            'SELECT * FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1',
            [email]
        );
        return rows.length > 0 ? UserModel._formatUser(rows[0]) : null;
    },

    /**
     * Find user by mobile number
     */
    findByMobileNumber: async (mobile_number) => {
        const variations = getSearchVariations(mobile_number);
        if (variations.length === 0) return null;

        const placeholders = variations.map(() => '?').join(', ');
        const rows = await query(
            `SELECT * FROM users WHERE mobile_number IN (${placeholders}) LIMIT 1`,
            variations
        );
        return rows.length > 0 ? UserModel._formatUser(rows[0]) : null;
    },

    /**
     * Find user by ID
     */
    findById: async (id) => {
        const rows = await query('SELECT * FROM users WHERE id = ? LIMIT 1', [id]);
        return rows.length > 0 ? UserModel._formatUser(rows[0]) : null;
    },

    /**
     * Find user by email or mobile number
     */
    findByEmailOrMobile: async (identifier) => {
        if (!identifier) return null;

        if (identifier.includes('@')) {
            const rows = await query(
                'SELECT * FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1',
                [identifier]
            );
            return rows.length > 0 ? UserModel._formatUser(rows[0]) : null;
        }

        const variations = getSearchVariations(identifier);
        const placeholders = variations.map(() => '?').join(', ');
        const rows = await query(
            `SELECT * FROM users WHERE mobile_number IN (${placeholders}) OR LOWER(email) = LOWER(?) LIMIT 1`,
            [...variations, identifier]
        );
        return rows.length > 0 ? UserModel._formatUser(rows[0]) : null;
    },

    /**
     * Check if a user exists with the given email, username, or mobile
     */
    findExisting: async (email, username, mobile_number) => {
        const variations = getSearchVariations(mobile_number);
        const phonePlaceholders = variations.map(() => '?').join(', ');

        const sql = `
            SELECT * FROM users 
            WHERE LOWER(email) = LOWER(?) 
               OR LOWER(username) = LOWER(?) 
               OR mobile_number IN (${phonePlaceholders})
            LIMIT 1
        `;

        const rows = await query(sql, [email, username, ...variations]);
        return rows.length > 0 ? UserModel._formatUser(rows[0]) : null;
    },

    /**
     * Create a new user
     */
    create: async (userData) => {
        const id = userData.id || generateId();
        const emailVerified = userData.email_verified === true ? 1 : 0;

        await query(
            `INSERT INTO users (id, username, full_name, email, mobile_number, password, upi_id, email_verified, role, profile_photo_url, profile_photo_delete_url, otp_code, otp_expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                id,
                userData.username,
                userData.full_name || userData.username,
                userData.email.toLowerCase(),
                userData.mobile_number || '',
                userData.password,
                userData.upi_id || '',
                emailVerified,
                userData.role || 'user',
                userData.profile_photo_url || '',
                userData.profile_photo_delete_url || '',
                userData.otp_code || null,
                userData.otp_expires_at || null
            ]
        );

        return await UserModel.findById(id);
    },

    /**
     * Update user fields by email
     */
    updateByEmail: async (email, updates) => {
        const user = await UserModel.findByEmail(email);
        if (!user) throw new Error('User not found');
        return await UserModel.updateById(user.id, updates);
    },

    /**
     * Update user fields by ID
     */
    updateById: async (id, updates) => {
        const keys = Object.keys(updates);
        if (keys.length === 0) return await UserModel.findById(id);

        const setClauses = [];
        const values = [];

        for (const [key, val] of Object.entries(updates)) {
            let col = key;
            let finalVal = val;

            if (key === 'email_verified') {
                finalVal = val === true ? 1 : 0;
            } else if (key === 'email') {
                finalVal = (val || '').toLowerCase();
            } else if (key === 'otp_expires_at') {
                finalVal = val ? Number(val) : null;
            }

            setClauses.push(`\`${col}\` = ?`);
            values.push(finalVal);
        }

        values.push(id);

        await query(
            `UPDATE users SET ${setClauses.join(', ')} WHERE id = ?`,
            values
        );

        return await UserModel.findById(id);
    },

    /**
     * Get all users (admin)
     */
    findAll: async () => {
        const rows = await query('SELECT * FROM users ORDER BY created_at DESC');
        return rows.map(UserModel._formatUser);
    },

    /**
     * Delete user by ID
     */
    deleteById: async (id) => {
        const user = await UserModel.findById(id);
        if (!user) throw new Error('User not found');
        await query('DELETE FROM users WHERE id = ?', [id]);
        return { id: user.id, email: user.email, username: user.username };
    },

    /**
     * Update user role
     */
    updateRole: async (id, role) => {
        await query('UPDATE users SET role = ? WHERE id = ?', [role, id]);
        return await UserModel.findById(id);
    }
};

module.exports = UserModel;
