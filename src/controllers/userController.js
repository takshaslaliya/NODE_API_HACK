const UserService = require('../services/userService');
const WhatsAppService = require('../services/whatsappService');

// ─── GET MY PROFILE ──────────────────────────────────────
const getProfile = async (req, res) => {
    try {
        const user = await UserService.getProfile(req.user.id);
        const waStatus = WhatsAppService.getStatus(req.user.id);
        user.whatsapp_connected = waStatus.status === 'connected';
        return res.status(200).json({ success: true, data: user });
    } catch (error) {
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

// ─── GET DASHBOARD ───────────────────────────────────────
const getDashboard = async (req, res) => {
    try {
        const dashboardData = await UserService.getDashboard(req.user.id);
        return res.status(200).json({ success: true, data: dashboardData });
    } catch (error) {
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

// ─── UPDATE MY PROFILE ──────────────────────────────────
const updateProfile = async (req, res) => {
    try {
        const { full_name, username, mobile_number, upi_id } = req.body;
        const profile_photo = req.file;
        const user = await UserService.updateProfile(req.user.id, { full_name, username, mobile_number, upi_id, profile_photo });
        return res.status(200).json({
            success: true,
            message: 'Profile updated successfully.',
            data: user,
        });
    } catch (error) {
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

// ─── CHANGE PASSWORD ─────────────────────────────────────
const changePassword = async (req, res) => {
    try {
        const { old_password, new_password } = req.body;
        if (!old_password || !new_password) {
            return res.status(400).json({ success: false, message: 'old_password and new_password are required.' });
        }
        await UserService.changePassword(req.user.id, old_password, new_password);
        return res.status(200).json({ success: true, message: 'Password changed successfully.' });
    } catch (error) {
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

// ─── CHECK REGISTRATION STATUS ───────────────────────────
const checkStatus = async (req, res) => {
    try {
        const { mobile_number } = req.body;
        const status = await UserService.checkRegistrationStatus(mobile_number);
        return res.status(200).json({ success: true, data: status });
    } catch (error) {
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

// ─── FIND MEMBER NAME ────────────────────────────────────
const getMemberName = async (req, res) => {
    try {
        const { mobile_number } = req.body;
        const result = await UserService.findMemberName(mobile_number);
        return res.status(200).json({ success: true, data: result });
    } catch (error) {
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

// ─── GET MONTHLY STATISTICS ─────────────────────────────
const getMonthlyStats = async (req, res) => {
    try {
        const stats = await UserService.getMonthlyStats(req.user.id);
        return res.status(200).json({ success: true, data: stats });
    } catch (error) {
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

// ─── ADD PERSONAL EXPENSE ────────────────────────────────
const addPersonalExpense = async (req, res) => {
    try {
        const { name, amount, type, date, category, description } = req.body;
        if (!name || amount === undefined) return res.status(400).json({ success: false, message: 'Name and amount are required.' });
        const result = await UserService.addPersonalExpense(req.user.id, { name, amount: parseFloat(amount), type, date, category, description });
        return res.status(201).json({ success: true, message: 'Personal expense recorded.', data: result });
    } catch (error) {
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

// ─── GET PERSONAL EXPENSES ───────────────────────────────
const getPersonalExpenses = async (req, res) => {
    try {
        const result = await UserService.getPersonalExpenses(req.user.id);
        return res.status(200).json({ success: true, data: result });
    } catch (error) {
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

// ─── UPDATE PERSONAL EXPENSE ─────────────────────────────
const updatePersonalExpense = async (req, res) => {
    try {
        const result = await UserService.updatePersonalExpense(req.user.id, req.params.id, req.body);
        return res.status(200).json({ success: true, message: 'Expense updated successfully.', data: result });
    } catch (error) {
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

// ─── GET MONTHLY DETAILS ────────────────────────────────
const getMonthlyDetails = async (req, res) => {
    try {
        const { month } = req.params;
        if (!month) return res.status(400).json({ success: false, message: 'Month is required (YYYY-MM).' });
        const result = await UserService.getMonthlyDetails(req.user.id, month);
        return res.status(200).json({ success: true, data: result });
    } catch (error) {
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

// ─── DELETE PERSONAL EXPENSE ─────────────────────────────
const deletePersonalExpense = async (req, res) => {
    try {
        await UserService.deletePersonalExpense(req.user.id, req.params.id);
        return res.status(200).json({ success: true, message: 'Expense deleted successfully.' });
    } catch (error) {
        return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

module.exports = { 
    getProfile, getDashboard, updateProfile, changePassword, 
    checkStatus, getMemberName, getMonthlyStats, getMonthlyDetails, 
    addPersonalExpense, getPersonalExpenses, updatePersonalExpense,
    deletePersonalExpense
};
