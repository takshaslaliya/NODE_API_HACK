const crypto = require('crypto');
const QRCode = require('qrcode');
const { query } = require('../config/db');
const { normalizePhone } = require('../utils/phoneUtils');
const { validateSchedule, computeNextRun } = require('../utils/reminderSchedule');
const { computeSettlements } = require('./settlementService');
const WhatsAppService = require('./whatsappService');
const UserModel = require('../models/userModel');
const NotificationModel = require('../models/notificationModel');

const MAX_REMINDERS_PER_USER = 100;
const DEFAULT_MESSAGE =
    'Hi %name%, a friendly reminder from %creditor%: ₹%amount% is still pending.\n%split_list%\nPlease pay when you can. Thank you!';

function httpError(statusCode, message) {
    const err = new Error(message);
    err.statusCode = statusCode;
    return err;
}

function format(row) {
    if (!row) return null;
    let personIds = [];
    try { personIds = JSON.parse(row.person_ids || '[]'); } catch (_) { }
    return {
        id: row.id,
        person_name: row.person_name,
        person_phone: row.person_phone,
        person_ids: personIds,
        frequency: row.frequency,
        interval_hours: row.interval_hours,
        weekdays: row.weekdays ? row.weekdays.split(',').map(Number) : [],
        day_of_month: row.day_of_month,
        time_of_day: row.time_of_day,
        tz_offset_minutes: row.tz_offset_minutes,
        message: row.message || '',
        include_qr: Boolean(row.include_qr),
        is_active: Boolean(row.is_active),
        next_run_at: row.next_run_at ? new Date(row.next_run_at).toISOString() : null,
        last_run_at: row.last_run_at ? new Date(row.last_run_at).toISOString() : null,
        last_status: row.last_status,
        last_detail: row.last_detail,
        send_count: row.send_count || 0,
        created_at: row.created_at,
    };
}

async function findOwned(userId, id) {
    const rows = await query('SELECT * FROM payment_reminders WHERE id = ? AND user_id = ? LIMIT 1', [id, userId]);
    if (rows.length === 0) throw httpError(404, 'Reminder not found.');
    return rows[0];
}

/**
 * What `person` currently owes `userId` (net, ₹) plus the unpaid items,
 * using the same numbers as the Settlement screen.
 */
async function outstandingFor(userId, personPhone, personIds = []) {
    const settlements = await computeSettlements(userId);
    const ids = new Set(personIds.map(String));
    const matches = settlements.filter(s =>
        (personPhone && s.phone && normalizePhone(s.phone) === personPhone) || ids.has(String(s.id))
    );
    let toReceive = 0, toSend = 0;
    const items = [];
    for (const s of matches) {
        toReceive += s.to_receive;
        toSend += s.to_send;
        for (const d of s.details || []) if (d.amount > 0) items.push(d);
    }
    const net = Math.round((toReceive - toSend) * 100) / 100;
    return { net, items };
}

const ReminderService = {
    DEFAULT_MESSAGE,

    list: async (userId, personPhone) => {
        const params = [userId];
        let sql = 'SELECT * FROM payment_reminders WHERE user_id = ?';
        if (personPhone) { sql += ' AND person_phone = ?'; params.push(normalizePhone(personPhone)); }
        sql += ' ORDER BY created_at DESC';
        return (await query(sql, params)).map(format);
    },

    create: async (userId, body) => {
        const personPhone = normalizePhone(body.person_phone);
        if (personPhone.length < 10) throw httpError(400, 'A valid person_phone is required.');
        const personName = String(body.person_name || '').trim().slice(0, 255) || personPhone;

        const { schedule, error } = validateSchedule(body);
        if (error) throw httpError(400, error);

        const [{ total }] = await query('SELECT COUNT(*) AS total FROM payment_reminders WHERE user_id = ?', [userId]);
        if (total >= MAX_REMINDERS_PER_USER) throw httpError(400, `You can have at most ${MAX_REMINDERS_PER_USER} reminders.`);

        const id = crypto.randomBytes(8).toString('hex');
        const isActive = body.is_active !== false;
        const nextRun = isActive ? computeNextRun(schedule, new Date()) : null;
        const personIds = Array.isArray(body.person_ids) ? body.person_ids.map(String).slice(0, 20) : [];

        await query(
            `INSERT INTO payment_reminders
             (id, user_id, person_name, person_phone, person_ids, frequency, interval_hours, weekdays, day_of_month,
              time_of_day, tz_offset_minutes, message, include_qr, is_active, next_run_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [id, userId, personName, personPhone, JSON.stringify(personIds), schedule.frequency, schedule.interval_hours,
                schedule.weekdays, schedule.day_of_month, schedule.time_of_day, schedule.tz_offset_minutes,
                String(body.message || '').slice(0, 2000), body.include_qr === true ? 1 : 0, isActive ? 1 : 0, nextRun]
        );
        return format(await findOwned(userId, id));
    },

    update: async (userId, id, body) => {
        const row = await findOwned(userId, id);
        const current = format(row);
        const merged = {
            frequency: body.frequency ?? current.frequency,
            interval_hours: body.interval_hours ?? current.interval_hours,
            weekdays: body.weekdays ?? current.weekdays,
            day_of_month: body.day_of_month ?? current.day_of_month,
            time_of_day: body.time_of_day ?? current.time_of_day,
            tz_offset_minutes: body.tz_offset_minutes ?? current.tz_offset_minutes,
        };
        const { schedule, error } = validateSchedule(merged);
        if (error) throw httpError(400, error);

        const isActive = body.is_active === undefined ? current.is_active : body.is_active === true;
        const message = body.message === undefined ? current.message : String(body.message).slice(0, 2000);
        const includeQr = body.include_qr === undefined ? current.include_qr : body.include_qr === true;
        const personName = body.person_name ? String(body.person_name).trim().slice(0, 255) : current.person_name;
        // Any schedule or activation change re-plans the next run from now.
        const nextRun = isActive ? computeNextRun(schedule, new Date()) : null;

        await query(
            `UPDATE payment_reminders SET person_name = ?, frequency = ?, interval_hours = ?, weekdays = ?, day_of_month = ?,
             time_of_day = ?, tz_offset_minutes = ?, message = ?, include_qr = ?, is_active = ?, next_run_at = ?
             WHERE id = ? AND user_id = ?`,
            [personName, schedule.frequency, schedule.interval_hours, schedule.weekdays, schedule.day_of_month,
                schedule.time_of_day, schedule.tz_offset_minutes, message, includeQr ? 1 : 0, isActive ? 1 : 0, nextRun,
                id, userId]
        );
        return format(await findOwned(userId, id));
    },

    remove: async (userId, id) => {
        await findOwned(userId, id);
        await query('DELETE FROM payment_reminders WHERE id = ? AND user_id = ?', [id, userId]);
        return true;
    },

    /**
     * Sends one reminder if the person still owes money. Never throws for
     * expected outcomes; returns { status, detail, amount }.
     */
    deliver: async (reminder) => {
        const { net, items } = await outstandingFor(reminder.user_id || reminder.owner_id, reminder.person_phone, reminder.person_ids);
        if (net <= 0.01) {
            return { status: 'skipped_settled', detail: 'All payments are settled; no message sent.', amount: 0 };
        }

        const owner = await UserModel.findById(reminder.user_id || reminder.owner_id);
        if (!owner) return { status: 'failed', detail: 'Owner account not found.', amount: net };
        const creditorName = owner.full_name || owner.username || 'SplitEase';

        const amountText = Number.isInteger(net) ? String(net) : net.toFixed(2);
        const splitList = items.length
            ? '\n' + items.map(d => `• ${d.name}: ₹${d.amount}`).join('\n')
            : '';
        const template = (reminder.message && reminder.message.trim()) ? reminder.message : DEFAULT_MESSAGE;
        const text = template
            .replace(/%name%/g, reminder.person_name || '')
            .replace(/%amount%/g, amountText)
            .replace(/%creditor%/g, creditorName)
            .replace(/%split_?list%/gi, splitList);

        let file = null;
        let note = '';
        if (reminder.include_qr) {
            if (owner.upi_id) {
                const upiUri = `upi://pay?pa=${owner.upi_id}&pn=${encodeURIComponent(creditorName)}&am=${amountText}&cu=INR`;
                file = { buffer: await QRCode.toBuffer(upiUri), mimetype: 'image/png' };
            } else {
                note = ' (QR skipped: no UPI ID in your profile)';
            }
        }

        try {
            await WhatsAppService.sendMessage(owner.id || owner.$id || reminder.user_id, reminder.person_phone, text, file);
            return { status: 'sent', detail: `Sent ₹${amountText} reminder${note}.`, amount: net };
        } catch (e) {
            return { status: 'failed', detail: e.message, amount: net };
        }
    },

    /** "Send now" from the app: same rules as a scheduled run. */
    sendNow: async (userId, id) => {
        const reminder = format(await findOwned(userId, id));
        const result = await ReminderService.deliver({ ...reminder, user_id: userId });
        await query(
            `UPDATE payment_reminders SET last_run_at = ?, last_status = ?, last_detail = ?,
             send_count = send_count + ? WHERE id = ?`,
            [new Date(), result.status, result.detail, result.status === 'sent' ? 1 : 0, id]
        );
        return result;
    },

    /** Preview of what the person owes right now (for the editor screen). */
    outstanding: async (userId, personPhone, personIds) =>
        outstandingFor(userId, normalizePhone(personPhone), personIds || []),

    _running: false,

    /**
     * Background tick: run every due reminder once. Each row is claimed by
     * moving its next_run_at forward first, so overlapping ticks or a second
     * server instance cannot send the same reminder twice.
     */
    processDue: async () => {
        if (ReminderService._running) return;
        ReminderService._running = true;
        try {
            const now = new Date();
            const due = await query(
                'SELECT * FROM payment_reminders WHERE is_active = 1 AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at LIMIT 50',
                [now]
            );
            for (const row of due) {
                const reminder = format(row);
                reminder.user_id = row.user_id;
                // Plan from "now" so a server outage produces one catch-up message, not a burst.
                const next = computeNextRun(reminder, now);
                const claim = await query(
                    'UPDATE payment_reminders SET next_run_at = ? WHERE id = ? AND next_run_at = ? AND is_active = 1',
                    [next, row.id, row.next_run_at]
                );
                if (!claim || claim.affectedRows !== 1) continue; // someone else took it

                let result;
                try {
                    result = await ReminderService.deliver(reminder);
                } catch (e) {
                    result = { status: 'failed', detail: e.message };
                }
                await query(
                    `UPDATE payment_reminders SET last_run_at = ?, last_status = ?, last_detail = ?,
                     send_count = send_count + ? WHERE id = ?`,
                    [now, result.status, result.detail, result.status === 'sent' ? 1 : 0, row.id]
                );
                console.log(`⏰ Reminder ${row.id} → ${reminder.person_phone}: ${result.status} (${result.detail})`);

                if (result.status === 'failed') {
                    // Tell the owner in-app so a disconnected WhatsApp doesn't fail silently.
                    await NotificationModel.create({
                        user_id: row.user_id,
                        title: 'Reminder not sent',
                        message: `Your scheduled reminder to ${reminder.person_name} could not be sent: ${result.detail}`,
                    }).catch(() => { });
                }
            }
        } catch (e) {
            if (!/doesn't exist/i.test(e.message)) console.error('❌ Error processing payment reminders:', e.message);
        } finally {
            ReminderService._running = false;
        }
    },
};

module.exports = ReminderService;
