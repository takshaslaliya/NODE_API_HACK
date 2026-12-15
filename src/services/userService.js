const UserModel = require('../models/userModel');
const GroupModel = require('../models/groupModel');
const PersonalExpenseModel = require('../models/personalExpenseModel');
const { query } = require('../config/db');
const bcrypt = require('bcryptjs');
const { ROLES, BCRYPT_SALT_ROUNDS } = require('../config/constants');
const { normalizePhone } = require('../utils/phoneUtils');
const { uploadToImgbb } = require('../utils/imgbb');
const { urlToBase64 } = require('../utils/imageUtils');

/**
 * User Service — business logic for user profile management
 */
const UserService = {
    /**
     * Get user profile by ID (includes total_splits count)
     */
    getProfile: async (userId) => {
        const user = await UserModel.findById(userId);
        if (!user) {
            const err = new Error('User not found.');
            err.statusCode = 404;
            throw err;
        }

        // Calculate total splits (top-level groups created by the user)
        const userGroups = await GroupModel.findByCreator(userId);
        const total_splits = userGroups.filter(g => !g.parent_id).length;


        // Convert photo to base64 for response
        if (user.profile_photo_url) {
            user.profile_photo_base64 = await urlToBase64(user.profile_photo_url);
        }

        return { ...user, total_splits };
    },

    /**
     * Update own profile
     */
    updateProfile: async (userId, { full_name, username, mobile_number, upi_id, profile_photo }) => {
        const updates = {};
        if (full_name) updates.full_name = full_name;
        if (username) updates.username = username;
        if (mobile_number) updates.mobile_number = mobile_number;
        if (upi_id !== undefined) updates.upi_id = upi_id;

        // Handle profile photo upload
        if (profile_photo && profile_photo.buffer) {
            const uploadResult = await uploadToImgbb(profile_photo.buffer, profile_photo.originalname || `user_${userId}_photo`);
            updates.profile_photo_url = uploadResult.url;
            updates.profile_photo_delete_url = uploadResult.delete_url;

            // Note: In a production app, we would ideally call the delete_url of the OLD photo here.
            // But since ImgBB delete URLs are usually web pages, we'll just skip the automated deletion for now.
        }

        if (Object.keys(updates).length === 0) {
            const err = new Error('No fields to update.');
            err.statusCode = 400;
            throw err;
        }

        const updatedUser = await UserModel.updateById(userId, updates);

        // Convert new photo to base64 for response
        if (updatedUser.profile_photo_url) {
            updatedUser.profile_photo_base64 = await urlToBase64(updatedUser.profile_photo_url);
        }

        return updatedUser;
    },

    /**
     * Change password
     */
    changePassword: async (userId, oldPassword, newPassword) => {
        const user = await UserModel.findById(userId);
        if (!user) {
            const err = new Error('User not found.');
            err.statusCode = 404;
            throw err;
        }

        // Need full user record with password
        const fullUser = await UserModel.findByEmail(user.email);
        const isMatch = await bcrypt.compare(oldPassword, fullUser.password);
        if (!isMatch) {
            const err = new Error('Current password is incorrect.');
            err.statusCode = 401;
            throw err;
        }

        const salt = await bcrypt.genSalt(BCRYPT_SALT_ROUNDS);
        const hashedPassword = await bcrypt.hash(newPassword, salt);
        await UserModel.updateById(userId, { password: hashedPassword });
    },

    /**
     * Get User Dashboard (owing, owed, recent groups)
     */
    getDashboard: async (userId) => {
        const user = await UserModel.findById(userId);
        if (!user) {
            const err = new Error('User not found.');
            err.statusCode = 404;
            throw err;
        }

        // Parallelize fetching all components of the dashboard
        const normalizedPhone = normalizePhone(user.mobile_number);
        const NotificationModel = require('../models/notificationModel');
        const [myMemberDocs, myCreatedGroups, waStatus, unread_notifications_count] = await Promise.all([
            GroupModel.getMemberDocsByUser(userId, normalizedPhone),
            GroupModel.findByCreator(userId),
            require('./whatsappService').getStatus(userId),
            NotificationModel.countUnreadByUser(userId)
        ]);

        // 1. Calculate money I owe to others
        const subgroupsIOweTo = myMemberDocs.filter(m => !m.is_paid && (m.remaining_amount ?? m.expense_amount) > 0);
        let money_to_send = 0;

        if (subgroupsIOweTo.length > 0) {
            // Fetch all unique groups concurrently
            const uniqueGroupIds = [...new Set(subgroupsIOweTo.map(m => m.group_id))];
            const groupsMap = {};
            const groupDocs = await Promise.all(uniqueGroupIds.map(id => GroupModel.findById(id)));
            groupDocs.forEach(g => { if (g) groupsMap[g.id] = g; });

            for (const memberDoc of subgroupsIOweTo) {
                const group = groupsMap[memberDoc.group_id];
                if (group && group.parent_id && group.created_by !== userId) {
                    money_to_send += (memberDoc.remaining_amount ?? memberDoc.expense_amount);
                }
            }
        }

        // 1.1 Add personal unpaid debts to money_to_send
        const myPersonalExpenses = await PersonalExpenseModel.findByUser(userId);
        const myUnpaidSpent = myPersonalExpenses.filter(e => e.is_spent && !e.is_paid);
        myUnpaidSpent.forEach(e => { money_to_send += e.amount; });

        // 2. Calculate money owed to me
        let money_to_receive = 0;
        const myCreatedSubGroups = myCreatedGroups.filter(g => g.parent_id);
        
        // 2.1 Add personal unpaid credits to money_to_receive
        const myUnpaidReceived = myPersonalExpenses.filter(e => !e.is_spent && !e.is_paid);
        myUnpaidReceived.forEach(e => { money_to_receive += e.amount; });

        if (myCreatedSubGroups.length > 0) {
            // Fetch members of all sub-groups concurrently
            const membersResults = await Promise.all(myCreatedSubGroups.map(sg => GroupModel.getMembers(sg.id)));

            membersResults.forEach(members => {
                for (const member of members) {
                    // If member is not me, and hasn't paid, they owe me
                    const owed = member.remaining_amount ?? member.expense_amount;
                    if (member.user_id !== userId && !member.is_paid && owed > 0) {
                        money_to_receive += owed;
                    }
                }
            });
        }

        // 3. Get last 2 main groups
        const GroupService = require('./groupService');
        const [myTopGroups, sharedGroups] = await Promise.all([
            GroupService.getMyGroups(userId),
            GroupService.getSharedGroups(userId)
        ]);

        const allMainGroups = [...myTopGroups, ...sharedGroups];
        allMainGroups.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
        const recent_groups = allMainGroups.slice(0, 2);

        return {
            user: {
                id: user.id,
                full_name: user.full_name,
                username: user.username,
                email: user.email,
                mobile_number: user.mobile_number,
                upi_id: user.upi_id,
                profile_photo_url: user.profile_photo_url || '',
                profile_photo_base64: user.profile_photo_url ? await urlToBase64(user.profile_photo_url) : '',
                whatsapp_connected: waStatus.status === 'connected',
            },
            money_to_send,
            money_to_receive,
            recent_groups,
            unread_notifications_count
        };
    },

    /**
     * Check Registration Status by Mobile Number
     */
    checkRegistrationStatus: async (mobile_number) => {
        if (!mobile_number) {
            const err = new Error('Mobile number is required.');
            err.statusCode = 400;
            throw err;
        }

        const normalizedPhone = normalizePhone(mobile_number);
        const user = await UserModel.findByMobileNumber(normalizedPhone);

        if (!user) {
            return {
                is_register: false,
                upi_id: false
            };
        }

        return {
            is_register: true,
            upi_id: user.upi_id ? user.upi_id : false
        };
    },

    /**
     * Find standard name for a phone number based on how others saved it
     */
    findMemberName: async (mobile_number) => {
        if (!mobile_number) {
            const err = new Error('Mobile number is required.');
            err.statusCode = 400;
            throw err;
        }

        const normalizedPhone = normalizePhone(mobile_number);

        // 1. Check if the user is registered. If they are, their official profile full_name is the best answer.
        const registeredUser = await UserModel.findByMobileNumber(normalizedPhone);
        if (registeredUser && registeredUser.full_name) {
            return { name: registeredUser.full_name, source: 'profile' };
        }

        // 2. If not registered, look at how everyone else saved them in group members
        const names = await GroupModel.findMemberNamesByPhone(normalizedPhone);

        if (!names || names.length === 0) {
            return { name: mobile_number, source: 'fallback' }; // Fallback to returning the number itself if completely unknown
        }

        // 3. Find the most common name
        const nameCounts = {};
        for (const name of names) {
            // Normalize slightly to group similar names
            const cleanName = name.trim();
            if (cleanName === '' || cleanName === mobile_number || cleanName === normalizedPhone) continue; // Ignore empty or just phone number entries

            nameCounts[cleanName] = (nameCounts[cleanName] || 0) + 1;
        }

        if (Object.keys(nameCounts).length === 0) {
            return { name: mobile_number, source: 'fallback' };
        }

        let mostCommonName = '';
        let maxCount = 0;

        for (const [name, count] of Object.entries(nameCounts)) {
            if (count > maxCount) {
                mostCommonName = name;
                maxCount = count;
            }
        }

        return { name: mostCommonName, source: 'contacts' };
    },
    /**
     * Get detailed transaction list for a specific month
     */
    /**
     * Get detailed transaction list for a specific month
     */
    /**
     * Get detailed transaction list for a specific month
     */
    getMonthlyDetails: async (userId, monthKey) => {
        const user = await UserModel.findById(userId);
        if (!user) {
            const err = new Error('User not found.');
            err.statusCode = 404;
            throw err;
        }

        const normalizedPhone = normalizePhone(user.mobile_number);
        
        // Parallel fetch for creator records and member records
        const [myCreatedGroups, myMemberDocs] = await Promise.all([
            GroupModel.findByCreator(userId),
            GroupModel.getMemberDocsByUser(userId, normalizedPhone)
        ]);

        const statsMap = [];

        // 1. Fetch group details for all involved groups to determine real payers
        const allGroupIds = [...new Set([
            ...myCreatedGroups.map(g => g.id),
            ...myMemberDocs.map(d => d.group_id)
        ])];
        
        const groupCache = {};
        const groupDocs = await Promise.all(allGroupIds.map(id => GroupModel.findById(id)));
        groupDocs.forEach(g => { if (g) groupCache[g.id] = g; });

        // 2. Fetch all members for these groups concurrently to find the Creditors (Payers)
        const groupMembersCache = {};
        const memberDocsPromises = allGroupIds.map(id => GroupModel.getMembers(id));
        const allMemberDocsResults = await Promise.all(memberDocsPromises);
        allGroupIds.forEach((id, idx) => { groupMembersCache[id] = allMemberDocsResults[idx]; });

        // Helper to check if a group or its parent is excluded
        const isExcluded = (gId) => {
            const group = groupCache[gId];
            if (!group) return false;
            if (group.exclude_from_stats === true) return true;
            if (group.parent_id && groupCache[group.parent_id]) {
                return groupCache[group.parent_id].exclude_from_stats === true;
            }
            return false;
        };

        // 3. Process each group exactly once from the user's perspective
        for (const groupId of allGroupIds) {
            const group = groupCache[groupId];
            if (!group) continue;
            
            // Skip if excluded (self or parent)
            if (isExcluded(groupId)) continue;

            const date = new Date(group.created_at || group.$createdAt);
            const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
            if (key !== monthKey) continue;

            const groupMembers = groupMembersCache[groupId] || [];
            
            // Identify if the user is a Creditor (means they paid)
            const myCreditorRecords = groupMembers.filter(m => 
                (m.to_user_id === userId || (m.to_phone_number && normalizePhone(m.to_phone_number) === normalizedPhone))
                && m.expense_amount > 0
            );

            // Identify if the user is a Debtor (means they owe)
            const myDebtorRecord = groupMembers.find(m => 
                (m.user_id === userId || (m.phone_number && normalizePhone(m.phone_number) === normalizedPhone))
                && m.to_user_id !== userId // don't count debts to self
                && m.expense_amount > 0
            );

            // LOGIC A: I am a Creditor (I PAID for others)
            if (myCreditorRecords.length > 0) {
                // I Sent the total_expense to the world
                statsMap.push({
                    id: group.id + '_spent',
                    name: group.name,
                    amount: group.total_expense,
                    type: 'Sent',
                    date: group.created_at || group.$createdAt,
                    group_id: group.id,
                    is_paid: myCreditorRecords[0].is_paid || false,
                    other_party: 'Initial Payment'
                });

                // And I am Receiving money back from each debtor
                for (const rec of myCreditorRecords) {
                    statsMap.push({
                        id: rec.id,
                        name: group.name,
                        amount: rec.expense_amount,
                        type: 'Received',
                        date: rec.joined_at || rec.$createdAt,
                        group_id: group.id,
                        is_paid: rec.is_paid || false,
                        other_party: rec.name || 'Friend'
                    });
                }
            } 
            // LOGIC B: I am only a Debtor (Someone else paid)
            else if (myDebtorRecord) {
                statsMap.push({
                    id: myDebtorRecord.id,
                    name: group.name,
                    amount: myDebtorRecord.expense_amount,
                    type: 'Sent',
                    date: myDebtorRecord.joined_at || myDebtorRecord.$createdAt,
                    group_id: group.id,
                    is_paid: myDebtorRecord.is_paid || false,
                    other_party: myDebtorRecord.to_name || 'Group Creator'
                });
            }
            // LOGIC C: Personal Expense (Self payment)
            else if (group.parent_id && group.total_expense > 0 && group.created_by === userId) {
                // For personal tracking with no other members
                // Find the member record for this specific user/expense to get the real is_paid status
                const selfMember = groupMembers.find(m => 
                    (m.user_id === userId || (m.phone_number && normalizePhone(m.phone_number) === normalizedPhone))
                );
                
                statsMap.push({
                    id: group.id + '_personal',
                    name: group.name,
                    amount: group.total_expense,
                    type: 'Sent',
                    date: group.created_at || group.$createdAt,
                    group_id: group.id,
                    is_paid: selfMember ? selfMember.is_paid : true,
                    other_party: 'Personal Tracking'
                });
            }
        }

        // 4. Include standalone personal expenses
        const myPersonalExpenses = await PersonalExpenseModel.findByUser(userId);
        for (const pe of myPersonalExpenses) {
            const date = new Date(pe.date);
            const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
            if (key !== monthKey) continue;

            statsMap.push({
                id: pe.id,
                name: pe.name,
                amount: pe.amount,
                type: pe.is_spent ? 'Sent' : 'Received',
                date: pe.date,
                category: pe.category,
                is_paid: pe.is_paid,
                other_party: pe.is_spent ? 'Personal (Spent)' : 'Personal (Received)'
            });
        }

        // Group splits have no category of their own; label them for category charts.
        for (const item of statsMap) {
            if (!item.category) item.category = item.group_id ? 'Group Split' : 'General';
        }

        // Sort by date descending
        return statsMap.sort((a, b) => new Date(b.date) - new Date(a.date));
    },

    /**
     * Get monthly statistics for spending and receiving
     */
    getMonthlyStats: async (userId) => {
        const user = await UserModel.findById(userId);
        if (!user) {
            const err = new Error('User not found.');
            err.statusCode = 404;
            throw err;
        }

        const normalizedPhone = normalizePhone(user.mobile_number);
        const [myCreatedGroups, myMemberDocs, myPersonalExpenses] = await Promise.all([
            GroupModel.findByCreator(userId),
            GroupModel.getMemberDocsByUser(userId, normalizedPhone),
            PersonalExpenseModel.findByUser(userId)
        ]);

        const statsMap = {};

        const getMonthStat = (dateInput) => {
            const date = new Date(dateInput);
            const monthKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
            if (!statsMap[monthKey]) {
                statsMap[monthKey] = {
                    month: monthKey,
                    spent: 0,
                    received: 0,
                    net: 0,
                    year: date.getFullYear(),
                    month_name: date.toLocaleString('default', { month: 'long' })
                };
            }
            return statsMap[monthKey];
        };

        // 1. Fetch group details for all involved groups
        const allGroupIds = [...new Set([
            ...myCreatedGroups.map(g => g.id),
            ...myMemberDocs.map(d => d.group_id)
        ])];
        
        // 1.1 Include parent groups in cache to allow inherited exclusion check
        const groupCache = {};
        const initialGroups = await Promise.all(allGroupIds.map(id => GroupModel.findById(id)));
        const allRelevantIds = new Set(allGroupIds);
        initialGroups.forEach(g => { if (g) { groupCache[g.id] = g; if (g.parent_id) allRelevantIds.add(g.parent_id); } });
        
        // Final cache with parents
        const finalGroupDocs = await Promise.all(Array.from(allRelevantIds).map(id => GroupModel.findById(id)));
        finalGroupDocs.forEach(g => { if (g) groupCache[g.id] = g; });

        // Helper to check if a group or its parent is excluded
        const isExcluded = (gId) => {
            const group = groupCache[gId];
            if (!group) return false;
            if (group.exclude_from_stats === true) return true;
            if (group.parent_id && groupCache[group.parent_id]) {
                return groupCache[group.parent_id].exclude_from_stats === true;
            }
            return false;
        };

        // 2. Fetch all members for these groups concurrently
        const groupMembersCache = {};
        const memberDocsPromises = allGroupIds.map(id => GroupModel.getMembers(id));
        const allMemberDocsResults = await Promise.all(memberDocsPromises);
        allGroupIds.forEach((id, idx) => { groupMembersCache[id] = allMemberDocsResults[idx]; });

        // 3. Process each group
        for (const groupId of allGroupIds) {
            const group = groupCache[groupId];
            if (!group || isExcluded(groupId)) continue;

            const date = new Date(group.created_at || group.$createdAt);
            const monthStat = getMonthStat(date);

            const groupMembers = groupMembersCache[groupId] || [];
            
            // Identify if the user is a Creditor
            const myCreditorRecords = groupMembers.filter(m => 
                (m.to_user_id === userId || (m.to_phone_number && normalizePhone(m.to_phone_number) === normalizedPhone))
                && m.expense_amount > 0
            );

            // Identify if the user is a Debtor
            const myDebtorRecord = groupMembers.find(m => 
                (m.user_id === userId || (m.phone_number && normalizePhone(m.phone_number) === normalizedPhone))
                && m.to_user_id !== userId
                && m.expense_amount > 0
            );

            if (myCreditorRecords.length > 0) {
                // I Paid the whole thing
                monthStat.spent += group.total_expense;
                // And I am receiving parts back
                for (const rec of myCreditorRecords) {
                    monthStat.received += rec.expense_amount;
                }
            } else if (myDebtorRecord) {
                // I only paid my share to a friend
                monthStat.spent += myDebtorRecord.expense_amount;
            } else if (group.parent_id && group.total_expense > 0 && group.created_by === userId) {
                // Personal (Legacy Solo Groups)
                monthStat.spent += group.total_expense;
            }
        }

        // 4. Process standalone personal expenses
        for (const pe of myPersonalExpenses) {
            const monthStat = getMonthStat(pe.date);
            if (pe.is_spent) {
                monthStat.spent += pe.amount;
            } else {
                monthStat.received += pe.amount;
            }
        }

        const result = Object.values(statsMap).map(s => ({
            ...s,
            spent: Math.round(s.spent * 100) / 100,
            received: Math.round(s.received * 100) / 100,
            net: Math.round((s.received - s.spent) * 100) / 100
        }));

        result.sort((a, b) => b.month.localeCompare(a.month));
        return result;
    },

    /**
     * Add a personal expense (spent or received)
     */
    /**
     * Add a record of a personal expense or received money 
     * WITHOUT creating a group
     */
    addPersonalExpense: async (userId, { name, amount, type, date, category, description }) => {
        const user = await UserModel.findById(userId);
        if (!user) {
            const err = new Error('User not found.');
            err.statusCode = 404;
            throw err;
        }

        const absAmount = Math.abs(amount);
        const isSpent = (type === 'Spent' || (amount < 0) || (type === undefined)); 

        return await PersonalExpenseModel.create({
            user_id: userId,
            name: name || 'Personal Expense',
            amount: absAmount,
            category: category || 'General',
            date: date || new Date().toISOString(),
            is_spent: isSpent,
            description: description || '',
            is_paid: false
        });
    },

    /**
     * Get all personal expenses for a user
     */
    getPersonalExpenses: async (userId) => {
        return await PersonalExpenseModel.findByUser(userId);
    },

    /**
     * Update a personal expense
     */
    updatePersonalExpense: async (userId, expenseId, updates) => {
        const expense = await PersonalExpenseModel.findById(expenseId);
        if (!expense) {
            const err = new Error('Expense not found.');
            err.statusCode = 404; throw err;
        }
        if (expense.user_id !== userId) {
            const err = new Error('Unauthorized.');
            err.statusCode = 403; throw err;
        }

        const allowed = {};
        if (updates.name) allowed.name = updates.name;
        if (updates.amount !== undefined) allowed.amount = Math.abs(updates.amount);
        if (updates.is_paid !== undefined) allowed.is_paid = updates.is_paid;
        if (updates.category) allowed.category = updates.category;
        if (updates.date) allowed.date = updates.date;
        if (updates.description !== undefined) allowed.description = updates.description;
        if (updates.type === 'Spent' || updates.type === 'Income') allowed.is_spent = updates.type === 'Spent';

        return await PersonalExpenseModel.update(expenseId, allowed);
    },

    /**
     * Delete a personal expense
     */
    deletePersonalExpense: async (userId, expenseId) => {
        const expense = await PersonalExpenseModel.findById(expenseId);
        if (!expense) {
            const err = new Error('Expense not found.');
            err.statusCode = 404; throw err;
        }
        if (expense.user_id !== userId) {
            const err = new Error('Unauthorized.');
            err.statusCode = 403; throw err;
        }
        await PersonalExpenseModel.delete(expenseId);
        // A bank SMS saved as this expense goes back to the bank review list.
        try {
            await query('UPDATE bank_transactions SET reviewed_as = NULL, personal_expense_id = NULL WHERE user_id = ? AND personal_expense_id = ?', [userId, expenseId]);
        } catch (e) {
            console.error('Could not release bank transaction:', e.message);
        }
        return true;
    },
};

module.exports = UserService;
