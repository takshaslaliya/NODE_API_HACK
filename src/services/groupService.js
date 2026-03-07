const GroupModel = require('../models/groupModel');
const UserModel = require('../models/userModel');
const { normalizePhone } = require('../utils/phoneUtils');
const { uploadToImgbb } = require('../utils/imgbb');
const { urlToBase64 } = require('../utils/imageUtils');

const GroupService = {
    GroupModel, // Expose model for direct use in controllers if needed
    /**
     * Create a top-level group and auto-add creator as member
     */
    createGroup: async (userId, { name, description }) => {
        const creator = await UserModel.findById(userId);
        const group = await GroupModel.create({
            name, description: description || '', created_by: userId, parent_id: '', total_expense: 0,
        });
        await GroupModel.addMember({
            group_id: group.id, user_id: userId, added_by: userId,
            name: creator ? creator.full_name : 'Unknown',
            phone_number: creator ? normalizePhone(creator.mobile_number) : '',
            is_registered: true, expense_amount: 0,
        });
        return group;
    },

    /**
     * Create a sub-group with total_expense and members + their shares
     * members = [{ name, phone_number, expense_amount }]
     */
    createSubGroup: async (userId, parentId, { name, description, total_expense, members }) => {
        const parent = await GroupModel.findById(parentId);
        if (!parent) {
            const err = new Error('Parent group not found.');
            err.statusCode = 404;
            throw err;
        }

        // Verify caller is a member of the parent group
        const isMember = await GroupModel.findMember(parentId, userId);
        if (!isMember && parent.created_by !== userId) {
            const err = new Error('You are not a member of the parent group.');
            err.statusCode = 403;
            throw err;
        }

        const creator = await UserModel.findById(userId);

        // Create sub-group with total expense
        const subGroup = await GroupModel.create({
            name, description: description || '', created_by: userId,
            parent_id: parentId, total_expense: total_expense || 0,
        });

        // Auto-add creator as member
        const normalizedCreatorPhone = creator ? normalizePhone(creator.mobile_number) : '';
        await GroupModel.addMember({
            group_id: subGroup.id, user_id: userId, added_by: userId,
            name: creator ? creator.full_name : 'Unknown',
            phone_number: normalizedCreatorPhone,
            is_registered: true, expense_amount: 0,
        });

        // Add members with their expense shares concurrently
        const addedMembers = [];
        if (members && Array.isArray(members)) {
            const memberPromises = members.map(async (m) => {
                if (!m.phone_number || !m.name) return null;

                const normalizedM = normalizePhone(m.phone_number);

                // SAFETY: Skip adding the creator/adder as a debtor member 
                // in their own solo/sub-group split
                if (normalizedM === normalizedCreatorPhone || (m.user_id && m.user_id === userId)) {
                    return null;
                }

                // Check if registered
                const registeredUser = await UserModel.findByEmailOrMobile(normalizedM);
                const is_registered = !!registeredUser;
                const linked_user_id = registeredUser ? (registeredUser.$id || registeredUser.id) : '';

                return GroupModel.addMember({
                    group_id: subGroup.id, user_id: linked_user_id, added_by: userId,
                    name: m.name, phone_number: normalizedM,
                    is_registered, expense_amount: m.expense_amount || 0,
                    // Explicitly set the creator as the creditor for these shares
                    to_user_id: userId,
                    to_name: creator ? creator.full_name : 'Unknown',
                    to_phone_number: normalizedCreatorPhone,
                    to_upi_id: creator ? creator.upi_id : ''
                });
            });

            const results = await Promise.all(memberPromises);
            addedMembers.push(...results.filter(m => m !== null));
        }

        const type = GroupService.getSplitType(addedMembers);
        return {
            id: subGroup.id,
            name: subGroup.name,
            total_amount: subGroup.total_expense || 0,
            type: type,
            members: addedMembers
        };
    },

    /**
     * Get all top-level groups
     */
    getMyGroups: async (userId) => {
        const user = await UserModel.findById(userId);
        const normalizedPhone = user ? normalizePhone(user.mobile_number) : '';

        const [groupIds, createdGroups] = await Promise.all([
            GroupModel.getGroupsByUser(userId, normalizedPhone),
            GroupModel.findByCreator(userId)
        ]);
        const allGroupIds = [...new Set([...groupIds, ...createdGroups.map(g => g.id)])];

        // Fetch all groups concurrently
        const groupFetchPromises = allGroupIds.map(gId => GroupModel.findById(gId));
        const fetchedGroups = await Promise.all(groupFetchPromises);

        // Filter valid top-level groups (Must be creator and no parent)
        const topLevelGroups = fetchedGroups.filter(g => g && !g.parent_id && g.created_by === userId);

        // Concurrently fetch members and sub-groups for each top-level group
        const enrichedGroupsPromises = topLevelGroups.map(async (group) => {
            const [members, subGroups] = await Promise.all([
                GroupModel.getMembers(group.id),
                GroupModel.getSubGroups(group.id)
            ]);

            let total_sub_expense = 0;
            for (const sg of subGroups) {
                total_sub_expense += (sg.total_expense || 0);
            }

            let split_type = 'solo';
            if (subGroups.length > 0) {
                const latestSubgroup = subGroups.sort((a, b) => new Date(b.created_at) - new Date(a.created_at))[0];
                const sgMembers = await GroupModel.getMembers(latestSubgroup.id);
                split_type = GroupService.getSplitType(sgMembers);
            }

            return {
                ...group,
                total_amount: total_sub_expense,
                total_expense: total_sub_expense,
                type: split_type,
                split_type: split_type,
                total_member: members.length,
                group_type: 'created',
                group_photo_url: group.group_photo_url || '',
                group_photo_base64: group.group_photo_url ? await urlToBase64(group.group_photo_url) : ''
            };
        });

        const groups = await Promise.all(enrichedGroupsPromises);

        // Sort by created_at descending just in case Promise.all changed ordering
        return groups.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    },

    /**
     * Internal helper to determine split type (solo or multiple)
     * "solo" if there is only one unique creditor (person receiving money)
     * "multiple" if there is more than one unique creditor
     */
    getSplitType: (members) => {
        const uniqueCreditors = new Set();
        members.forEach(m => {
            if (m.to_phone_number || m.to_user_id) {
                const creditorId = m.to_phone_number || m.to_user_id;
                uniqueCreditors.add(creditorId);
            }
        });
        return uniqueCreditors.size > 1 ? 'multiple' : 'solo';
    },

    /**
     * Get split type for a sub-group (internal)
     */
    getSubGroupType: async (subGroupId) => {
        const sgMembers = await GroupModel.getMembers(subGroupId);
        return GroupService.getSplitType(sgMembers);
    },

    /**
     * Get groups where the user is a member but NOT the creator
     */
    getSharedGroups: async (userId) => {
        // 1. Find all group IDs where the user is a member
        const user = await UserModel.findById(userId);
        const normalizedPhone = user ? normalizePhone(user.mobile_number) : '';

        const groupIds = await GroupModel.getGroupsByUser(userId, normalizedPhone);
        if (!groupIds || groupIds.length === 0) return [];

        // 2. Fetch those specific groups
        const groupsPromises = groupIds.map(id => GroupModel.findById(id));
        const rawGroups = await Promise.all(groupsPromises);

        // 3. Filter out groups the user actually created or nulls
        const sharedGroups = rawGroups.filter(g => g && g.created_by !== userId && !g.parent_id);

        // 4. Enrich them with member counts, etc.
        const enrichedGroupsPromises = sharedGroups.map(async (group) => {
            const members = await GroupModel.getMembers(group.id);
            const subGroups = await GroupModel.getSubGroups(group.id);

            let total_sub_expense = 0;
            let split_type = 'solo';

            // If there are sub-groups, the split_type for the main group 
            // is derived from the latest sub-group
            if (subGroups.length > 0) {
                const latestSubgroup = subGroups.sort((a, b) => new Date(b.created_at) - new Date(a.created_at))[0];
                const sgMembers = await GroupModel.getMembers(latestSubgroup.id);
                split_type = GroupService.getSplitType(sgMembers);
            }

            for (const sg of subGroups) {
                total_sub_expense += (sg.total_expense || 0);
            }

            return {
                ...group,
                total_amount: total_sub_expense,
                total_expense: total_sub_expense,
                type: split_type,
                split_type: split_type,
                total_member: members.length,
                group_type: 'shared',
                group_photo_url: group.group_photo_url || '',
                group_photo_base64: group.group_photo_url ? await urlToBase64(group.group_photo_url) : ''
            };
        });

        const groups = await Promise.all(enrichedGroupsPromises);
        return groups.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    },

    /**
     * Get group details with members, expenses, and sub-groups
     */
    getGroupDetails: async (userId, groupId) => {
        const group = await GroupModel.findById(groupId);
        if (!group) {
            const err = new Error('Group not found.');
            err.statusCode = 404;
            throw err;
        }

        const isMember = await GroupModel.findMember(groupId, userId);
        if (!isMember && group.created_by !== userId) {
            if (group.parent_id) {
                const isParentMember = await GroupModel.findMember(group.parent_id, userId);
                if (!isParentMember) {
                    const err = new Error('You are not a member of this group.');
                    err.statusCode = 403;
                    throw err;
                }
            } else {
                const err = new Error('You are not a member of this group.');
                err.statusCode = 403;
                throw err;
            }
        }

        const [members, subGroups] = await Promise.all([
            GroupModel.getMembers(groupId),
            GroupModel.getSubGroups(groupId)
        ]);

        const subGroupsWithDetails = await Promise.all(subGroups.map(async (sg) => {
            const sgMembers = await GroupModel.getMembers(sg.id);
            const type = GroupService.getSplitType(sgMembers);
            return {
                id: sg.id,
                name: sg.name,
                total_amount: sg.total_expense || 0,
                total_member: sgMembers.length,
                type: type,
                main_group_name: group.name
            };
        }));

        // Group level split_type: derive from members if it's a sub-group, 
        // or from the latest sub-group if it's a parent group.
        let group_split_type = GroupService.getSplitType(members);
        if (subGroupsWithDetails.length > 0) {
            const sortedSubgroups = [...subGroupsWithDetails].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
            group_split_type = sortedSubgroups[0].split_type;
        }

        return {
            ...group,
            total_amount: group.total_expense || 0,
            type: group_split_type,
            split_type: group_split_type,
            group_photo_url: group.group_photo_url || '',
            group_photo_base64: group.group_photo_url ? await urlToBase64(group.group_photo_url) : '',
            members,
            sub_groups: subGroupsWithDetails
        };
    },

    /**
     * Update group (creator only)
     */
    updateGroup: async (userId, groupId, updates) => {
        const group = await GroupModel.findById(groupId);
        if (!group) {
            const err = new Error('Group not found.');
            err.statusCode = 404; throw err;
        }
        if (group.created_by !== userId) {
            const err = new Error('Only the group creator can update.');
            err.statusCode = 403; throw err;
        }

        const allowed = {};
        if (updates.name) allowed.name = updates.name;
        if (updates.description !== undefined) allowed.description = updates.description;
        if (updates.total_expense !== undefined) allowed.total_expense = updates.total_expense;

        // Handle group photo upload
        if (updates.group_photo && updates.group_photo.buffer) {
            const uploadResult = await uploadToImgbb(updates.group_photo.buffer, updates.group_photo.originalname || `group_${groupId}_photo`);
            allowed.group_photo_url = uploadResult.url;
            allowed.group_photo_delete_url = uploadResult.delete_url;
        }

        const updated = await GroupModel.update(groupId, allowed);
        const type = await GroupService.getSubGroupType(groupId);
        return {
            id: updated.id,
            name: updated.name,
            total_amount: updated.total_expense || 0,
            type: type,
            group_photo_url: updated.group_photo_url || '',
            group_photo_base64: updated.group_photo_url ? await urlToBase64(updated.group_photo_url) : ''
        };
    },

    /**
     * Delete group + sub-groups + all members (creator only)
     */
    deleteGroup: async (userId, groupId) => {
        const group = await GroupModel.findById(groupId);
        if (!group) {
            const err = new Error('Group not found.');
            err.statusCode = 404; throw err;
        }
        if (group.created_by !== userId) {
            const err = new Error('Only the group creator can delete.');
            err.statusCode = 403; throw err;
        }

        const subGroups = await GroupModel.getSubGroups(groupId);

        await Promise.all(subGroups.map(async (sg) => {
            const sgMembers = await GroupModel.getMembers(sg.id);
            await Promise.all(sgMembers.map(m => GroupModel.removeMember(m.id)));
            await GroupModel.deleteById(sg.id);
        }));

        const members = await GroupModel.getMembers(groupId);
        await Promise.all(members.map(m => GroupModel.removeMember(m.id)));

        await GroupModel.deleteById(groupId);
        return {
            id: group.id,
            name: group.name,
            total_amount: group.total_expense || 0,
            type: group.parent_id ? 'solo' : 'multiple' // Simple fallback for deleted items
        };
    },

    /**
     * Add a member by phone + name + expense
     */
    addMember: async (userId, groupId, { phone_number, name, expense_amount }) => {
        const group = await GroupModel.findById(groupId);
        if (!group) {
            const err = new Error('Group not found.');
            err.statusCode = 404; throw err;
        }

        const callerMember = await GroupModel.findMember(groupId, userId);
        if (!callerMember && group.created_by !== userId) {
            const err = new Error('You are not a member of this group.');
            err.statusCode = 403; throw err;
        }

        const normalizedPhone = normalizePhone(phone_number);
        const existingByPhone = await GroupModel.findMemberByPhone(groupId, normalizedPhone);
        if (existingByPhone) {
            const err = new Error('A member with this phone number is already in this group.');
            err.statusCode = 409; throw err;
        }

        const registeredUser = await UserModel.findByEmailOrMobile(normalizedPhone);
        const is_registered = !!registeredUser;
        const linked_user_id = registeredUser ? (registeredUser.$id || registeredUser.id) : '';

        const creator = await UserModel.findById(userId);

        return await GroupModel.addMember({
            group_id: groupId, user_id: linked_user_id, added_by: userId,
            name, phone_number: normalizedPhone, is_registered, expense_amount: expense_amount || 0,
            // Explicitly set the adder as the creditor if an expense is provided
            to_user_id: expense_amount > 0 ? userId : '',
            to_name: expense_amount > 0 ? (creator ? creator.full_name : 'Unknown') : '',
            to_phone_number: expense_amount > 0 ? (creator ? creator.mobile_number : '') : '',
            to_upi_id: expense_amount > 0 ? (creator ? creator.upi_id : '') : ''
        });
    },

    /**
     * Edit a member's expense amount (and optionally name)
     */
    editMemberExpense: async (userId, groupId, memberId, updatesData) => {
        const group = await GroupModel.findById(groupId);
        if (!group) {
            const err = new Error('Group not found.');
            err.statusCode = 404; throw err;
        }
        if (group.created_by !== userId) {
            const err = new Error('Only the group creator can edit member expenses.');
            err.statusCode = 403; throw err;
        }

        const member = await GroupModel.findMemberById(memberId);
        if (!member) {
            const err = new Error('Member not found in this group.');
            err.statusCode = 404; throw err;
        }
        if (member.group_id !== groupId) {
            const err = new Error('Member does not belong to this group.');
            err.statusCode = 400; throw err;
        }

        const updates = {};
        if (updatesData.expense_amount !== undefined) updates.expense_amount = updatesData.expense_amount;
        if (updatesData.name) updates.name = updatesData.name;
        if (updatesData.is_paid !== undefined) updates.is_paid = updatesData.is_paid;

        return await GroupModel.updateMember(memberId, updates);
    },

    /**
     * Update a member's payment status (is_paid)
     */
    updateMemberStatus: async (userId, groupId, memberId, { is_paid }) => {
        const group = await GroupModel.findById(groupId);
        if (!group) {
            const err = new Error('Group not found.');
            err.statusCode = 404; throw err;
        }

        // Only creator or the member themselves can update their payment status
        if (group.created_by !== userId) {
            const isSelf = await GroupModel.findMember(groupId, userId);
            if (!isSelf || isSelf.id !== memberId) {
                const err = new Error('You do not have permission to update this member status.');
                err.statusCode = 403; throw err;
            }
        }

        const member = await GroupModel.findMemberById(memberId);
        if (!member) {
            const err = new Error('Member not found.');
            err.statusCode = 404; throw err;
        }
        if (member.group_id !== groupId) {
            const err = new Error('Member does not belong to this group.');
            err.statusCode = 400; throw err;
        }

        return await GroupModel.updateMember(memberId, { is_paid });
    },

    /**
     * Remove member
     */
    removeMember: async (userId, groupId, memberId) => {
        const group = await GroupModel.findById(groupId);
        if (!group) {
            const err = new Error('Group not found.');
            err.statusCode = 404; throw err;
        }

        const member = await GroupModel.findMemberById(memberId);
        if (!member || member.group_id !== groupId) {
            const err = new Error('Member not found in this group.');
            err.statusCode = 404; throw err;
        }

        if (group.created_by !== userId && member.user_id !== userId) {
            const err = new Error('Only the group creator or the member themselves can remove.');
            err.statusCode = 403; throw err;
        }

        if (member.user_id === group.created_by) {
            const err = new Error('Group creator cannot be removed.');
            err.statusCode = 400; throw err;
        }

        await GroupModel.removeMember(memberId);
    },

    /**
     * Refactored: Saves a multi-payer split into database as ONE consolidated group
     */
    saveSplitToDB: async (userId, parentId, expense_name, transactions, parentMembers, upiIds) => {
        // Create ONE SubGroup representing the entire expense
        let total_expense = 0;
        transactions.forEach(t => total_expense += t.amount);

        const subGroup = await GroupModel.create({
            name: expense_name,
            description: `Split settlement`,
            created_by: userId,
            parent_id: parentId,
            total_expense: Math.round(total_expense * 100) / 100
        });

        // Loop through transactions and add each one as a "debt" member in this group
        const createdMembers = [];
        const { normalizePhone } = require('../utils/phoneUtils');

        for (const tx of transactions) {
            const fromNorm = normalizePhone(tx.from);
            const toNorm = normalizePhone(tx.to);

            // Find debtor and creditor in parent members with normalization
            const debtor = parentMembers.find(m => normalizePhone(m.phone_number) === fromNorm || m.name === tx.from || m.user_id === tx.from) || { name: tx.from, phone_number: tx.from, user_id: '' };
            const creditor = parentMembers.find(m => normalizePhone(m.phone_number) === toNorm || m.name === tx.to || m.user_id === tx.to) || { name: tx.to, phone_number: tx.to, user_id: '' };

            // Determine UPI ID for creditor
            let creditorUpiId = upiIds[tx.to] || '';
            if (creditor.user_id) {
                const userDoc = await UserModel.findById(creditor.user_id);
                if (userDoc && !userDoc.upi_id && creditorUpiId) {
                    await UserModel.updateById(creditor.user_id, { upi_id: creditorUpiId });
                } else if (userDoc && userDoc.upi_id) {
                    creditorUpiId = userDoc.upi_id;
                }
            }

            // Create a member record that represents: Debtor owes Creditor $X
            const memberDoc = await GroupModel.addMember({
                group_id: subGroup.id,
                user_id: debtor.user_id,
                added_by: userId,
                name: debtor.name,
                phone_number: debtor.phone_number,
                is_registered: !!debtor.user_id,
                expense_amount: tx.amount,
                // New directed debt fields:
                to_user_id: creditor.user_id || '',
                to_name: creditor.name,
                to_phone_number: creditor.phone_number,
                to_upi_id: creditorUpiId
            });

            createdMembers.push(memberDoc);
        }

        const type = GroupService.getSplitType(createdMembers);

        return {
            group: {
                id: subGroup.id,
                name: subGroup.name,
                total_amount: subGroup.total_expense || 0,
                type: type
            },
            members: createdMembers
        };
    },
};

module.exports = GroupService;
