const ReminderService = require('../services/reminderService');

const handle = (fn, okStatus = 200) => async (req, res) => {
    try {
        const data = await fn(req);
        return res.status(okStatus).json({ success: true, data });
    } catch (error) {
        if (!error.statusCode) console.error('Reminder API error:', error);
        return res.status(error.statusCode || 500).json({
            success: false,
            message: error.statusCode ? error.message : 'Internal server error',
        });
    }
};

module.exports = {
    // GET /api/reminders?person_phone=...
    list: handle(req => ReminderService.list(req.user.id, req.query.person_phone)),
    // POST /api/reminders
    create: handle(req => ReminderService.create(req.user.id, req.body || {}), 201),
    // PUT /api/reminders/:id
    update: handle(req => ReminderService.update(req.user.id, req.params.id, req.body || {})),
    // DELETE /api/reminders/:id
    remove: handle(req => ReminderService.remove(req.user.id, req.params.id)),
    // POST /api/reminders/:id/send-now
    sendNow: handle(req => ReminderService.sendNow(req.user.id, req.params.id)),
    // POST /api/reminders/outstanding { person_phone, person_ids }
    outstanding: handle(req => ReminderService.outstanding(req.user.id, req.body?.person_phone, req.body?.person_ids)),
    // GET /api/reminders/default-message
    defaultMessage: handle(async () => ({ message: ReminderService.DEFAULT_MESSAGE })),
};
