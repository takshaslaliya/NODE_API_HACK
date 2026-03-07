const GroupModel = require('../models/groupModel');
const UserModel = require('../models/userModel');
const { normalizePhone } = require('../utils/phoneUtils');

const getPersonalSettlement = async (req, res) => {
    try {
        const userId = req.user.id;
        const user = await UserModel.findById(userId);
        const normalizedPhone = user ? normalizePhone(user.mobile_number) : '';

        const { databases, DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID, Query } = require('../config/appwrite');

        const payerQueries = [Query.equal('user_id', userId)];
        if (normalizedPhone) payerQueries.push(Query.equal('phone_number', normalizedPhone));

        const creditorQueries = [Query.equal('to_user_id', userId)];
        if (normalizedPhone) creditorQueries.push(Query.equal('to_phone_number', normalizedPhone));

        const [payerDocs, creditorDocs, addedByDocs] = await Promise.all([
            databases.listDocuments(DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID, [
                payerQueries.length > 1 ? Query.or(payerQueries) : payerQueries[0],
                Query.limit(500),
            ]).catch(() => ({ documents: [] })),
            databases.listDocuments(DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID, [
                creditorQueries.length > 1 ? Query.or(creditorQueries) : creditorQueries[0],
                Query.limit(500),
            ]).catch(() => ({ documents: [] })),
            databases.listDocuments(DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID, [
                Query.equal('added_by', userId),
                Query.limit(500),
            ]).catch(() => ({ documents: [] }))
        ]);

        const allDocs = [...payerDocs.documents, ...creditorDocs.documents, ...addedByDocs.documents];

        const uniqueDocs = [];
        const seenIds = new Set();
        for (const doc of allDocs) {
            if (!seenIds.has(doc.$id)) {
                seenIds.add(doc.$id);
                uniqueDocs.push(doc);
            }
        }

        const settlements = {};

        // Unified identity map to link phones and user IDs
        const phoneToId = {};
        const idToPhone = {};

        // Populate identity map from all available docs
        for (const doc of uniqueDocs) {
            if (doc.user_id && doc.phone_number) {
                const norm = normalizePhone(doc.phone_number);
                phoneToId[norm] = doc.user_id;
                idToPhone[doc.user_id] = norm;
            }
            if (doc.to_user_id && doc.to_phone_number) {
                const norm = normalizePhone(doc.to_phone_number);
                phoneToId[norm] = doc.to_user_id;
                idToPhone[doc.to_user_id] = norm;
            }
        }

        const getSettlement = (id, name, phone) => {
            const normPhone = phone ? normalizePhone(phone) : (id ? idToPhone[id] : '');
            const resolvedId = id || (normPhone ? phoneToId[normPhone] : '');

            // Use normalized phone as primary key if available, otherwise ID
            const key = normPhone || resolvedId;

            if (!key) return null;
            if (!settlements[key]) {
                settlements[key] = {
                    id: resolvedId || key,
                    name: name || 'Unknown',
                    phone: phone || normPhone || '',
                    to_receive: 0,
                    to_send: 0,
                    details: []
                };
            }
            return settlements[key];
        };

        const groupCache = {};
        const uniqueGroupIds = [...new Set(uniqueDocs.map(doc => doc.group_id).filter(id => id))];
        const groupDocs = await Promise.all(uniqueGroupIds.map(async (id) => {
            try {
                const { databases, DATABASE_ID, GROUPS_COLLECTION_ID } = require('../config/appwrite');
                const g = await databases.getDocument(DATABASE_ID, GROUPS_COLLECTION_ID, id);
                return { id, name: g.name };
            } catch (e) {
                return { id, name: 'Unknown Expense' };
            }
        }));
        groupDocs.forEach(g => groupCache[g.id] = g.name);

        for (const doc of uniqueDocs) {
            if (doc.is_paid || !doc.expense_amount || doc.expense_amount <= 0) continue;

            const isPayer = (doc.user_id === userId || (doc.phone_number && normalizePhone(doc.phone_number) === normalizedPhone));
            const isCreditor = (doc.to_user_id === userId || (doc.to_phone_number && normalizePhone(doc.to_phone_number) === normalizedPhone) || (!doc.to_user_id && !doc.to_phone_number && doc.added_by === userId));

            const expenseName = groupCache[doc.group_id];
            if (!expenseName || expenseName === 'Unknown Expense') continue;

            if (isPayer && !isCreditor) {
                // I owe them. (I SEND money to them).
                const otherPhone = doc.to_phone_number;
                const otherUserId = doc.to_user_id || (!otherPhone ? doc.added_by : null);
                const otherName = doc.to_name || 'Unknown';

                // SAFETY: Never include yourself
                if ((otherUserId && otherUserId === userId) || (otherPhone && normalizePhone(otherPhone) === normalizedPhone)) continue;

                const other = getSettlement(otherUserId, otherName, otherPhone);
                if (other) {
                    other.to_send += doc.expense_amount; // I send
                    other.details.push({
                        name: expenseName,
                        amount: -doc.expense_amount,
                        transaction_id: doc.$id
                    });
                }
            } else if (isCreditor && !isPayer) {
                // They owe me. (I RECEIVE money from them).
                const otherUserId = doc.user_id;
                const otherName = doc.name || 'Unknown';
                const otherPhone = doc.phone_number || '';

                // SAFETY: Never include yourself
                if ((otherUserId && otherUserId === userId) || (otherPhone && normalizePhone(otherPhone) === normalizedPhone)) continue;

                const other = getSettlement(otherUserId, otherName, otherPhone);
                if (other) {
                    other.to_receive += doc.expense_amount; // I receive
                    other.details.push({
                        name: expenseName,
                        amount: doc.expense_amount,
                        transaction_id: doc.$id
                    });
                }
            }
        }

        const keysToHydrate = Object.keys(settlements).filter(key => {
            const s = settlements[key];
            const isNumeric = /^\d+$/.test((s.name || '').replace(/[\s+]/g, ''));
            return !s.name || s.name === 'Unknown' || isNumeric;
        });

        if (keysToHydrate.length > 0) {
            await Promise.all(keysToHydrate.map(async (key) => {
                const s = settlements[key];
                let foundUser = null;
                try {
                    if (key.length > 15) {
                        foundUser = await UserModel.findById(key);
                    }
                    if (!foundUser && s.phone) {
                        foundUser = await UserModel.findByMobileNumber(s.phone);
                    }

                    if (foundUser && foundUser.full_name) {
                        s.name = foundUser.full_name;
                    }
                } catch (e) { }
            }));
        }

        const formattedSettlements = Object.values(settlements).map(s => {
            const net_total = s.to_receive - s.to_send;
            let status = 'Settled';
            if (net_total > 0) status = 'Takes';
            else if (net_total < 0) status = 'Gives';

            return {
                ...s,
                to_receive: Math.round(s.to_receive * 100) / 100,
                to_send: Math.round(s.to_send * 100) / 100,
                net_total: Math.round(net_total * 100) / 100,
                status
            };
        });

        const activeSettlements = formattedSettlements.filter(s => s.to_receive > 0 || s.to_send > 0);
        activeSettlements.sort((a, b) => b.net_total - a.net_total);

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

        const { databases, DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID, Query } = require('../config/appwrite');

        const meOwesQuery = [
            Query.or([
                Query.equal('user_id', userId),
                ...(normalizedPhone ? [Query.equal('phone_number', normalizedPhone)] : [])
            ]),
            Query.or([
                Query.equal('to_user_id', id),
                ...(targetPhone ? [Query.equal('to_phone_number', targetPhone)] : [])
            ]),
            Query.equal('is_paid', false),
            Query.limit(100)
        ];

        const theyOweQuery = [
            Query.or([
                Query.equal('user_id', id),
                ...(targetPhone ? [Query.equal('phone_number', targetPhone)] : [])
            ]),
            Query.or([
                Query.equal('to_user_id', userId),
                Query.equal('added_by', userId),
                ...(normalizedPhone ? [Query.equal('to_phone_number', normalizedPhone)] : [])
            ]),
            Query.equal('is_paid', false),
            Query.limit(100)
        ];

        const [meOwesDocs, theyOweDocs] = await Promise.all([
            databases.listDocuments(DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID, meOwesQuery),
            databases.listDocuments(DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID, theyOweQuery)
        ]);

        const allDocsToSettle = [...meOwesDocs.documents, ...theyOweDocs.documents];

        // 3. Strict filtering in JS to avoid settling other people's debts
        const finalDocsToSettle = allDocsToSettle.filter(doc => {
            const isTargetPayer = (doc.user_id === id || normalizePhone(doc.phone_number) === targetPhone);
            const isTargetCreditor = (doc.to_user_id === id || normalizePhone(doc.to_phone_number) === targetPhone);

            const isMePayer = (doc.user_id === userId || normalizePhone(doc.phone_number) === normalizedPhone);

            // Me is Creditor if: Explicitly Me, OR (No explicit creditor AND Me is added_by creator)
            const isMeCreditor = (doc.to_user_id === userId || normalizePhone(doc.to_phone_number) === normalizedPhone ||
                (!doc.to_user_id && !doc.to_phone_number && doc.added_by === userId));

            // Transaction must be strictly (Me -> Them) OR (Them -> Me)
            return (isMePayer && isTargetCreditor) || (isTargetPayer && isMeCreditor);
        });

        if (finalDocsToSettle.length === 0) {
            return res.status(200).json({ success: true, message: 'No relevant pending transactions found to settle.' });
        }

        // Bulk update to paid
        await Promise.all(finalDocsToSettle.map(doc =>
            databases.updateDocument(DATABASE_ID, GROUP_MEMBERS_COLLECTION_ID, doc.$id, { is_paid: true })
        ));

        return res.status(200).json({
            success: true,
            message: `Successfully settled ${allDocsToSettle.length} transactions.`,
            count: allDocsToSettle.length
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

        // Find recipient to get their user_id if id is a phone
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

module.exports = {
    getPersonalSettlement,
    settleAllWithPerson,
    notifyPaid
};
