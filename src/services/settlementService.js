const GroupModel = require('../models/groupModel');
const UserModel = require('../models/userModel');
const { normalizePhone } = require('../utils/phoneUtils');
const { query } = require('../config/db');

/**
 * Per-person balances for a user: who owes them (to_receive) and whom they owe
 * (to_send), across all unpaid split records. Shared by the settlement API and
 * the scheduled payment reminders so both always agree on the numbers.
 */
async function computeSettlements(userId) {
    const user = await UserModel.findById(userId);
    const normalizedPhone = user ? normalizePhone(user.mobile_number) : '';

    // Fetch all group members records involving this user (as payer, creditor, or creator)
    const uniqueDocs = await GroupModel.getMemberDocsByUser(userId, normalizedPhone);

    const settlements = {};

    // Unified identity map to link phones and user IDs
    const phoneToId = {};
    const idToPhone = {};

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
    const uniqueGroupIds = [...new Set(uniqueDocs.map(doc => doc.group_id).filter(Boolean))];
    
    if (uniqueGroupIds.length > 0) {
        const placeholders = uniqueGroupIds.map(() => '?').join(', ');
        const groupRows = await query(`SELECT id, name FROM \`groups\` WHERE id IN (${placeholders})`, uniqueGroupIds);
        groupRows.forEach(g => groupCache[g.id] = g.name);
    }

    for (const doc of uniqueDocs) {
        // Partial payments reduce what is still owed.
        const owed = doc.remaining_amount ?? doc.expense_amount;
        if (doc.is_paid || !owed || owed <= 0) continue;

        const isPayer = (doc.user_id === userId || (doc.phone_number && normalizePhone(doc.phone_number) === normalizedPhone));
        const isCreditor = (doc.to_user_id === userId || (doc.to_phone_number && normalizePhone(doc.to_phone_number) === normalizedPhone) || (!doc.to_user_id && !doc.to_phone_number && doc.added_by === userId));

        const expenseName = groupCache[doc.group_id] || 'Expense';

        if (isPayer && !isCreditor) {
            // I owe them. (I SEND money to them).
            const otherPhone = doc.to_phone_number;
            const otherUserId = doc.to_user_id || (!otherPhone ? doc.added_by : null);
            const otherName = doc.to_name || 'Unknown';

            // SAFETY: Never include yourself
            if ((otherUserId && otherUserId === userId) || (otherPhone && normalizePhone(otherPhone) === normalizedPhone)) continue;

            const other = getSettlement(otherUserId, otherName, otherPhone);
            if (other) {
                other.to_send += owed;
                other.details.push({
                    name: expenseName,
                    amount: -owed,
                    transaction_id: doc.id || doc.$id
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
                other.to_receive += owed;
                other.details.push({
                    name: expenseName,
                    amount: owed,
                    transaction_id: doc.id || doc.$id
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

    return activeSettlements;
}

module.exports = { computeSettlements };
