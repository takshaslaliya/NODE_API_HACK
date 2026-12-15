const GroupModel = require('../models/groupModel');
const UserModel = require('../models/userModel');
const { normalizePhone } = require('../utils/phoneUtils');
const { query } = require('../config/db');
const { computeSettlements } = require('../services/settlementService');

const getPersonalSettlement = async (req, res) => {
    try {
        const activeSettlements = await computeSettlements(req.user.id);
        return res.status(200).json({ success: true, data: activeSettlements });

    } catch (error) {
        console.error('Error in getPersonalSettlement:', error);
        return res.status(500).json({ success: false, message: 'Internal server error' });
    }
};

const settleAllWithPerson = async (req, res) => {
    try {
        const userId = req.user.id;
        const { id } = req.body;

        if (!id) {
            return res.status(400).json({ success: false, message: 'Person ID or Phone is required.' });
        }

        const user = await UserModel.findById(userId);
        const normalizedPhone = user ? normalizePhone(user.mobile_number) : '';
        const targetPhone = normalizePhone(id);

        const memberDocs = await GroupModel.getMemberDocsByUser(userId, normalizedPhone);

        const docsToSettle = memberDocs.filter(doc => {
            if (doc.is_paid) return false;

            const isTargetPayer = (doc.user_id === id || normalizePhone(doc.phone_number) === targetPhone);
            const isTargetCreditor = (doc.to_user_id === id || normalizePhone(doc.to_phone_number) === targetPhone);

            const isMePayer = (doc.user_id === userId || normalizePhone(doc.phone_number) === normalizedPhone);
            const isMeCreditor = (doc.to_user_id === userId || normalizePhone(doc.to_phone_number) === normalizedPhone ||
                (!doc.to_user_id && !doc.to_phone_number && doc.added_by === userId));

            return (isMePayer && isTargetCreditor) || (isTargetPayer && isMeCreditor);
        });

        if (docsToSettle.length === 0) {
            return res.status(200).json({ success: true, message: 'No relevant pending transactions found to settle.' });
        }

        const ids = docsToSettle.map(d => d.id || d.$id);
        const placeholders = ids.map(() => '?').join(', ');
        await query(`UPDATE group_members SET is_paid = 1 WHERE id IN (${placeholders})`, ids);

        return res.status(200).json({
            success: true,
            message: `Successfully settled ${docsToSettle.length} transactions.`,
            count: docsToSettle.length
        });

    } catch (error) {
        console.error('Error in settleAllWithPerson:', error);
        return res.status(500).json({ success: false, message: 'Internal server error' });
    }
};

const notifyPaid = async (req, res) => {
    try {
        const userId = req.user.id;
        const { id, amount } = req.body;

        if (!id || !amount) {
            return res.status(400).json({ success: false, message: 'Recipient ID/Phone and amount are required.' });
        }

        const user = await UserModel.findById(userId);
        const senderName = user ? (user.full_name || user.username) : 'Someone';

        let recipientId = id;
        let recipientName = 'User';

        if (id.length < 15 && /^\d+$/.test(id.replace(/[+]/g, ''))) {
            const recipientUser = await UserModel.findByMobileNumber(normalizePhone(id));
            if (recipientUser) {
                recipientId = recipientUser.$id || recipientUser.id;
                recipientName = recipientUser.full_name || recipientUser.username;
            } else {
                return res.status(404).json({ success: false, message: 'Recipient not found in system.' });
            }
        } else {
            const recipientUser = await UserModel.findById(id);
            if (recipientUser) {
                recipientName = recipientUser.full_name || recipientUser.username;
            }
        }

        const NotificationService = require('../services/notificationService');
        await NotificationService.sendNotification(userId, {
            user_ids: [recipientId],
            title: 'Payment Received Update',
            message: `${senderName} has notified you that they paid ₹${amount}. Please verify and settle the balance.`
        });

        return res.status(200).json({
            success: true,
            message: `Notification sent to ${recipientName}.`,
            data: {
                recipient: recipientName,
                amount: amount
            }
        });

    } catch (error) {
        console.error('Error in notifyPaid:', error);
        return res.status(500).json({ success: false, message: 'Internal server error' });
    }
};

// ─── SETTLEMENT NOTES ─────────────────────────────────
const SettlementNoteModel = require('../models/settlementNoteModel');

const listNotes = async (req, res) => {
    try {
        const phone = normalizePhone(req.query.person_phone);
        const data = phone
            ? await SettlementNoteModel.listFor(req.user.id, phone)
            : await SettlementNoteModel.countsByPerson(req.user.id);
        return res.status(200).json({ success: true, data });
    } catch (error) {
        console.error('Error in listNotes:', error);
        return res.status(500).json({ success: false, message: 'Internal server error' });
    }
};

const addNote = async (req, res) => {
    try {
        const phone = normalizePhone(req.body.person_phone);
        const note = String(req.body.note || '').trim();
        if (phone.length < 10) return res.status(400).json({ success: false, message: 'A valid person_phone is required.' });
        if (!note) return res.status(400).json({ success: false, message: 'Note cannot be empty.' });
        if (note.length > 1000) return res.status(400).json({ success: false, message: 'Note is too long (max 1000 characters).' });
        let amount = null;
        if (req.body.amount !== undefined && req.body.amount !== null && req.body.amount !== '') {
            amount = Math.round(parseFloat(req.body.amount) * 100) / 100;
            if (!Number.isFinite(amount) || amount < 0) return res.status(400).json({ success: false, message: 'Invalid amount.' });
        }
        const data = await SettlementNoteModel.create({ user_id: req.user.id, person_phone: phone, note, amount });
        return res.status(201).json({ success: true, message: 'Note added.', data });
    } catch (error) {
        console.error('Error in addNote:', error);
        return res.status(500).json({ success: false, message: 'Internal server error' });
    }
};

const deleteNote = async (req, res) => {
    try {
        const ok = await SettlementNoteModel.remove(req.user.id, req.params.id);
        if (!ok) return res.status(404).json({ success: false, message: 'Note not found.' });
        return res.status(200).json({ success: true, message: 'Note deleted.' });
    } catch (error) {
        console.error('Error in deleteNote:', error);
        return res.status(500).json({ success: false, message: 'Internal server error' });
    }
};

module.exports = {
    listNotes,
    addNote,
    deleteNote,
    getPersonalSettlement,
    settleAllWithPerson,
    notifyPaid
};
