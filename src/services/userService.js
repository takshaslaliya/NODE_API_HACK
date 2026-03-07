const UserModel = require('../models/userModel');
const GroupModel = require('../models/groupModel');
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
        const subgroupsIOweTo = myMemberDocs.filter(m => !m.is_paid && m.expense_amount > 0);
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
                    money_to_send += memberDoc.expense_amount;
                }
            }
        }

        // 2. Calculate money owed to me
        let money_to_receive = 0;
        const myCreatedSubGroups = myCreatedGroups.filter(g => g.parent_id);

        if (myCreatedSubGroups.length > 0) {
            // Fetch members of all sub-groups concurrently
            const membersResults = await Promise.all(myCreatedSubGroups.map(sg => GroupModel.getMembers(sg.id)));

            membersResults.forEach(members => {
                for (const member of members) {
                    // If member is not me, and hasn't paid, they owe me
                    if (member.user_id !== userId && !member.is_paid && member.expense_amount > 0) {
                        money_to_receive += member.expense_amount;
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
    }
};

module.exports = UserService;
