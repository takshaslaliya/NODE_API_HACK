const { query } = require('../config/db');
const crypto = require('crypto');

function generateId() {
    return crypto.randomBytes(8).toString('hex');
}

const AchievementsService = {
    /**
     * Get all available achievements
     */
    getAllAchievements: async () => {
        const rows = await query('SELECT * FROM achievements ORDER BY gold_required ASC');
        return rows.map(r => ({
            id: r.id,
            $id: r.id,
            title: r.title,
            description: r.description,
            type: r.type,
            gold_required: parseInt(r.gold_required, 10) || 1,
            icon: r.icon || '',
            points: parseInt(r.points, 10) || 0,
            created_at: r.created_at,
            $createdAt: r.created_at
        }));
    },

    /**
     * Get user's achievements with progress
     */
    getUserAchievements: async (userId) => {
        const allAchievements = await AchievementsService.getAllAchievements();

        const userProgress = await query(
            'SELECT * FROM user_achievements WHERE user_id = ?',
            [userId]
        );

        const progressMap = {};
        userProgress.forEach(up => {
            progressMap[up.achievement_id] = up;
        });

        return allAchievements.map(ach => {
            const progress = progressMap[ach.id];
            return {
                id: ach.id,
                title: ach.title,
                description: ach.description,
                type: ach.type,
                current_progress: progress ? parseInt(progress.current_progress, 10) : 0,
                is_unlocked: progress ? Boolean(progress.is_unlocked) : false,
                unlocked_at: progress && progress.unlocked_at ? new Date(progress.unlocked_at).toISOString() : null
            };
        });
    },

    /**
     * Track an action and update progress
     * type: 'regular_split', 'sub_split', 'app_usage'
     */
    trackAction: async (userId, type, increment = 1) => {
        const achievementsList = await query(
            'SELECT * FROM achievements WHERE type = ?',
            [type]
        );

        if (achievementsList.length === 0) return [];

        const unlockedNow = [];

        for (const achievement of achievementsList) {
            const existing = await query(
                'SELECT * FROM user_achievements WHERE user_id = ? AND achievement_id = ? LIMIT 1',
                [userId, achievement.id]
            );

            let newProgress = increment;

            if (existing.length > 0) {
                const progressDoc = existing[0];
                if (progressDoc.is_unlocked) continue; // Already unlocked

                newProgress = parseInt(progressDoc.current_progress, 10) + increment;
                const isUnlocked = newProgress >= (achievement.gold_required || 1);
                const unlockedAt = isUnlocked ? new Date() : null;

                await query(
                    `UPDATE user_achievements 
                     SET current_progress = ?, is_unlocked = ?, unlocked_at = ?
                     WHERE id = ?`,
                    [newProgress, isUnlocked ? 1 : 0, unlockedAt, progressDoc.id]
                );

                if (isUnlocked) {
                    unlockedNow.push({
                        id: achievement.id,
                        title: achievement.title,
                        description: achievement.description
                    });
                }
            } else {
                const id = generateId();
                const isUnlocked = newProgress >= (achievement.gold_required || 1);
                const unlockedAt = isUnlocked ? new Date() : null;

                await query(
                    `INSERT INTO user_achievements (id, user_id, achievement_id, current_progress, is_unlocked, unlocked_at)
                     VALUES (?, ?, ?, ?, ?, ?)`,
                    [id, userId, achievement.id, newProgress, isUnlocked ? 1 : 0, unlockedAt]
                );

                if (isUnlocked) {
                    unlockedNow.push({
                        id: achievement.id,
                        title: achievement.title,
                        description: achievement.description
                    });
                }
            }
        }

        return unlockedNow;
    }
};

module.exports = AchievementsService;
