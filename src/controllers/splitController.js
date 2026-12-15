const GroupService = require('../services/groupService');
const AchievementsService = require('../services/achievementsService');

function invalid(message) {
    throw Object.assign(new Error(message), { statusCode: 400 });
}

function paise(value) {
    const units = Math.round(value * 100);
    if (typeof value !== 'number' || value < 0 || !Number.isSafeInteger(units) ||
        Math.abs(value * 100 - units) > 0.00001) invalid('Invalid currency amount');
    return units;
}

function calculateSplitBalances(total, members, payments) {
    if (!Array.isArray(members) || typeof payments !== 'object' || Array.isArray(payments))
        invalid('Invalid participants or payments');
    const ids = [...new Set([...members, ...Object.keys(payments)])].sort();
    if (!ids.length || ids.some(id => typeof id !== 'string' || !id.trim())) invalid('Invalid participant');
    const amount = paise(total);
    if (!amount || Object.values(payments).reduce((sum, v) => sum + paise(v), 0) !== amount)
        invalid('Payments must equal the bill total');
    const base = Math.floor(amount / ids.length);
    const balances = Object.create(null);
    ids.forEach((id, i) => {
        const paid = Object.hasOwn(payments, id) ? paise(payments[id]) : 0;
        balances[id] = paid - base - (i < amount % ids.length ? 1 : 0);
    });
    return { split_per_person: total / ids.length, balances };
}

exports.calculateSplit = async (req, res) => {
    try {
        const { total_amount, members, payments } = req.body;

        if (!total_amount || !members || !payments) {
            return res.status(400).json({ success: false, message: 'Missing required fields (total_amount, members, payments)' });
        }

        const { split_per_person, balances } = calculateSplitBalances(total_amount, members, payments);

        const debtors = [];
        const creditors = [];

        for (const [member, balance] of Object.entries(balances)) {
            if (balance < 0) debtors.push({ member, amount: Math.abs(balance) });
            else if (balance > 0) creditors.push({ member, amount: balance });
        }

        // Sort to optimize settlement (greedy)
        debtors.sort((a, b) => b.amount - a.amount);
        creditors.sort((a, b) => b.amount - a.amount);

        const transactions = [];

        let i = 0; // debtors index
        let j = 0; // creditors index

        while (i < debtors.length && j < creditors.length) {
            const debtor = debtors[i];
            const creditor = creditors[j];

            const settlementAmount = Math.min(debtor.amount, creditor.amount);

            transactions.push({
                from: debtor.member,
                to: creditor.member,
                amount: settlementAmount / 100
            });

            debtor.amount -= settlementAmount;
            creditor.amount -= settlementAmount;

            if (Math.abs(debtor.amount) === 0) i++;
            if (Math.abs(creditor.amount) === 0) j++;
        }

        res.json({
            success: true,
            split_per_person: Math.round(split_per_person * 100) / 100,
            transactions
        });

    } catch (error) {
        if (error.statusCode === 400) return res.status(400).json({ success: false, message: error.message });
        console.error('Error in calculateSplit:', error);
        res.status(500).json({ success: false, message: 'Internal server error' });
    }
};

exports.updateSplit = async (req, res) => {
    try {
        const { total_amount, members, payments, transactions, group_id, expense_name, upi_ids } = req.body;

        if (!total_amount || !members || !payments || !transactions || !group_id || !expense_name) {
            return res.status(400).json({ success: false, message: 'Missing required fields (total_amount, members, payments, transactions, group_id, expense_name)' });
        }

        const { balances } = calculateSplitBalances(total_amount, members, payments);
        if (!Array.isArray(transactions)) invalid('Expected a list of transfers');
        for (const t of transactions) {
            if (!t || !(balances[t.from] < 0 && balances[t.to] > 0)) invalid('Invalid transfer participants');
            const amount = paise(t.amount);
            if (!amount || amount > -balances[t.from] || amount > balances[t.to]) invalid('Invalid transfer amount');
            balances[t.from] += amount;
            balances[t.to] -= amount;
        }
        if (Object.values(balances).some(v => v !== 0)) invalid('Unsettled split balance');

        // Save to DB (Required)
        const parentGroup = await GroupService.getGroupDetails(req.user.id, group_id);
        const savedSubgroups = await GroupService.saveSplitToDB(req.user.id, group_id, expense_name, transactions, parentGroup.members, upi_ids || {}, total_amount);
        const unlockedAchievements = await AchievementsService.trackAction(req.user.id, 'sub_split');

        res.json({
            success: true,
            message: 'Custom split is valid and settled perfectly.',
            transactions,
            saved_subgroups: savedSubgroups,
            unlocked_achievements: unlockedAchievements
        });

    } catch (error) {
        if (error.statusCode === 400) return res.status(400).json({ success: false, message: error.message });
        console.error('Error in updateSplit:', error);
        res.status(500).json({ success: false, message: 'Internal server error' });
    }
};

exports.getSplitDetails = async (req, res) => {
    try {
        const { id } = req.params;
        const groupDetails = await GroupService.getGroupDetails(req.user.id, id);

        // Filter out records missing a seeker (from) phone number.
        // We are more lenient with 'to_phone_number' here to recover solo splits with missing creditor data.
        const validTransactions = groupDetails.members
            .filter(m => m.phone_number?.trim())
            .map(m => ({
                from: m.phone_number,
                to: m.to_phone_number || '',
                amount: m.expense_amount,
                is_paid: m.is_paid || false,
                paid_amount: m.paid_amount || 0,
                remaining_amount: m.remaining_amount ?? (m.is_paid ? 0 : m.expense_amount),
                member_id: m.id
            }));

        const total_amount = groupDetails.total_amount || groupDetails.total_expense || 0;

        // Identify Creditors (people who are owed money)
        const creditorSet = new Set(validTransactions.map(t => t.to).filter(c => c && c.trim()));
        const creditors = Array.from(creditorSet);

        let payments = {};
        let members = [];

        // Attempt to find a valid payer phone for solo splits if missing from records
        let payerPhone = creditors[0] || '';
        if (!payerPhone && groupDetails.type === 'solo') {
            const payerMember = groupDetails.members.find(m => (m.expense_amount === 0 || m.expense_amount < 0.01) && m.phone_number);
            if (payerMember) payerPhone = payerMember.phone_number;
        }

        // SPECIAL LOGIC: Solo splits have only one payer/creditor
        if (groupDetails.type === 'solo' && payerPhone) {
            payments[payerPhone] = total_amount;

            // Patch transactions so the UI sees the correct creditor
            validTransactions.forEach(t => {
                if (!t.to || !t.to.trim()) t.to = payerPhone;
            });

            members = validTransactions.map(t => t.from);
        } else {
            // MULTIPLE SPLIT OR FALLBACK: 
            const allParticipants = new Set();
            const total_received = {};
            const total_owed = {};

            validTransactions.forEach(t => {
                allParticipants.add(t.from);
                if (t.to) allParticipants.add(t.to);
                if (t.to) {
                    total_received[t.to] = (total_received[t.to] || 0) + t.amount;
                }
                total_owed[t.from] = (total_owed[t.from] || 0) + t.amount;
            });

            const participantsArray = Array.from(allParticipants);
            const avg_share = total_amount / (participantsArray.length || 1);

            const allCreditors = Array.from(new Set([...creditors, ...Object.keys(total_received)]));
            allCreditors.forEach(p => {
                const received = total_received[p] || 0;
                const owed = total_owed[p] || 0;
                payments[p] = Math.round((avg_share + received - owed) * 100) / 100;
            });

            members = validTransactions.map(t => t.from);
        }

        const upi_ids = {};
        validTransactions.forEach(t => {
            const member = groupDetails.members.find(m => m.id === t.member_id);
            if (member && member.to_upi_id) {
                upi_ids[t.to] = member.to_upi_id;
            }
        });

        res.json({
            success: true,
            data: {
                total_amount,
                members,
                payments,
                transactions: validTransactions,
                group_id: groupDetails.parent_id,
                sub_group_id: groupDetails.id,
                expense_name: groupDetails.name,
                type: groupDetails.type,
                split_type: groupDetails.type,
                upi_ids
            }
        });
    } catch (error) {
        if (error.statusCode === 400) return res.status(400).json({ success: false, message: error.message });
        res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

exports.updateSplitTransaction = async (req, res) => {
    try {
        const { memberId } = req.params;
        const { expense_amount, is_paid, name } = req.body;

        // Find the member to get the group_id first
        const member = await GroupService.GroupModel.findMemberById(memberId);
        if (!member) return res.status(404).json({ success: false, message: 'Transaction record not found.' });

        const result = await GroupService.editMemberExpense(req.user.id, member.group_id, memberId, { expense_amount, is_paid, name });
        res.json({ success: true, message: 'Transaction updated successfully.', data: result });
    } catch (error) {
        if (error.statusCode === 400) return res.status(400).json({ success: false, message: error.message });
        res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

// POST /api/split/transaction/:memberId/partial-payment  { amount }
exports.recordPartialPayment = async (req, res) => {
    try {
        const { memberId } = req.params;
        const member = await GroupService.GroupModel.findMemberById(memberId);
        if (!member) return res.status(404).json({ success: false, message: 'Transaction record not found.' });
        const result = await GroupService.recordPartialPayment(req.user.id, member.group_id, memberId, req.body.amount);
        const message = result.is_paid
            ? 'Payment recorded. Fully paid now.'
            : `₹${result.paid_amount} paid, ₹${result.remaining_amount} remaining.`;
        res.json({ success: true, message, data: result });
    } catch (error) {
        if (error.statusCode === 400) return res.status(400).json({ success: false, message: error.message });
        res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

exports.deleteSplit = async (req, res) => {
    try {
        const { id } = req.params;
        await GroupService.deleteGroup(req.user.id, id);
        res.json({ success: true, message: 'Split group deleted successfully.' });
    } catch (error) {
        if (error.statusCode === 400) return res.status(400).json({ success: false, message: error.message });
        res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

