const GroupService = require('../services/groupService');
const AchievementsService = require('../services/achievementsService');

const calculateSplitBalances = (total_amount, members, payments) => {
    // A participant is anyone who is either in the members list or made a payment
    const participantSet = new Set([...members, ...Object.keys(payments)]);
    const participants = Array.from(participantSet);

    // Split the total amount by all participants
    const split_per_person = total_amount / participants.length;
    const balances = {};

    // Initialize balances for all participants
    participants.forEach(p => {
        balances[p] = 0 - split_per_person;
    });

    // Add payments made by users
    for (const [member, amountPaid] of Object.entries(payments)) {
        // Since we added all payment keys to participantSet, this will always be defined
        balances[member] += amountPaid;
    }

    return { split_per_person, balances, participants };
};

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
            if (balance < -0.01) debtors.push({ member, amount: Math.abs(balance) });
            else if (balance > 0.01) creditors.push({ member, amount: balance });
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
                amount: Math.round(settlementAmount * 100) / 100
            });

            debtor.amount -= settlementAmount;
            creditor.amount -= settlementAmount;

            if (Math.abs(debtor.amount) < 0.01) i++;
            if (Math.abs(creditor.amount) < 0.01) j++;
        }

        res.json({
            success: true,
            split_per_person: Math.round(split_per_person * 100) / 100,
            transactions
        });

    } catch (error) {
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

        const sumPayments = Object.values(payments).reduce((acc, val) => acc + val, 0);
        if (Math.abs(sumPayments - total_amount) > 0.01) {
            return res.status(400).json({ success: false, message: `Validation failed: Total payments (${sumPayments}) do not match total_amount (${total_amount}).` });
        }

        const { balances: expectedBalances } = calculateSplitBalances(total_amount, members, payments);

        const resultingBalances = { ...expectedBalances };
        const amountSent = {};

        for (const t of transactions) {
            const { from, to, amount } = t;
            if (resultingBalances[from] === undefined) resultingBalances[from] = 0;
            if (resultingBalances[to] === undefined) resultingBalances[to] = 0;

            resultingBalances[from] += amount; // from pays 'amount', reducing their debt (-)
            resultingBalances[to] -= amount;   // to receives 'amount', reducing their credit (+)

            if (!amountSent[from]) amountSent[from] = 0;
            amountSent[from] += amount;
        }

        // 1. All balances are settled correctly
        for (const [member, bal] of Object.entries(resultingBalances)) {
            if (Math.abs(bal) > 0.01) {
                return res.status(400).json({ success: false, message: `Validation failed: ${member} is left with a non-zero balance of ${Math.round(bal * 100) / 100}.` });
            }
        }

        // 2. No user pays more than required
        for (const [member, sent] of Object.entries(amountSent)) {
            const initialDebt = expectedBalances[member] < 0 ? Math.abs(expectedBalances[member]) : 0;
            if (sent > initialDebt + 0.01) {
                return res.status(400).json({ success: false, message: `Validation failed: ${member} pays ${sent} but only owes ${Math.round(initialDebt * 100) / 100}.` });
            }
        }

        // Save to DB (Required)
        const parentGroup = await GroupService.getGroupDetails(req.user.id, group_id);
        const savedSubgroups = await GroupService.saveSplitToDB(req.user.id, group_id, expense_name, transactions, parentGroup.members, upi_ids || {});
        const unlockedAchievements = await AchievementsService.trackAction(req.user.id, 'sub_split');

        res.json({
            success: true,
            message: 'Custom split is valid and settled perfectly.',
            transactions,
            saved_subgroups: savedSubgroups,
            unlocked_achievements: unlockedAchievements
        });

    } catch (error) {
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
        res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

exports.deleteSplit = async (req, res) => {
    try {
        const { id } = req.params;
        await GroupService.deleteGroup(req.user.id, id);
        res.json({ success: true, message: 'Split group deleted successfully.' });
    } catch (error) {
        res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

