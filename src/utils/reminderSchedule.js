/**
 * Schedule maths for payment reminders. Pure functions: no DB, no clock.
 *
 * Times are stored in UTC; the schedule itself (weekday, day of month, time of
 * day) is in the owner's local time, given as a fixed UTC offset in minutes.
 * We shift into "local" by adding the offset and then read the UTC fields,
 * which avoids depending on the server's own time zone.
 */

const FREQUENCIES = ['hourly', 'daily', 'weekly', 'monthly'];
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

function parseTime(timeOfDay) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(timeOfDay || '').trim());
    if (!m) return null;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h > 23 || min > 59) return null;
    return { h, min };
}

function parseWeekdays(weekdays) {
    const list = Array.isArray(weekdays) ? weekdays : String(weekdays || '').split(',');
    const days = [...new Set(list.map(d => Number(String(d).trim())).filter(d => Number.isInteger(d) && d >= 0 && d <= 6))];
    return days.sort((a, b) => a - b);
}

/**
 * Validates and normalises a schedule. Returns { schedule } or { error }.
 */
function validateSchedule(input) {
    const frequency = String(input.frequency || '').toLowerCase();
    if (!FREQUENCIES.includes(frequency)) {
        return { error: `frequency must be one of: ${FREQUENCIES.join(', ')}` };
    }
    const time = parseTime(input.time_of_day);
    if (!time) return { error: 'time_of_day must be HH:MM (24-hour)' };

    let tz = input.tz_offset_minutes === undefined || input.tz_offset_minutes === null
        ? 330 : Number(input.tz_offset_minutes);
    if (!Number.isFinite(tz) || tz < -720 || tz > 840) return { error: 'tz_offset_minutes is out of range' };
    tz = Math.round(tz);

    const schedule = {
        frequency,
        time_of_day: `${String(time.h).padStart(2, '0')}:${String(time.min).padStart(2, '0')}`,
        tz_offset_minutes: tz,
        interval_hours: null,
        weekdays: null,
        day_of_month: null,
    };

    if (frequency === 'hourly') {
        const n = Number(input.interval_hours);
        if (!Number.isInteger(n) || n < 1 || n > 23) return { error: 'interval_hours must be a whole number from 1 to 23' };
        schedule.interval_hours = n;
    } else if (frequency === 'weekly') {
        const days = parseWeekdays(input.weekdays);
        if (days.length === 0) return { error: 'Pick at least one weekday' };
        schedule.weekdays = days.join(',');
    } else if (frequency === 'monthly') {
        const d = Number(input.day_of_month);
        if (!Number.isInteger(d) || d < 1 || d > 31) return { error: 'day_of_month must be from 1 to 31' };
        schedule.day_of_month = d;
    }
    return { schedule };
}

function daysInMonth(year, month0) {
    return new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate();
}

/**
 * The first run strictly after `after` (a Date), as a UTC Date.
 */
function computeNextRun(schedule, after) {
    const time = parseTime(schedule.time_of_day);
    if (!time) return null;
    const offset = Number(schedule.tz_offset_minutes || 0) * MIN;
    const afterLocal = after.getTime() + offset; // "local" ms, read with getUTC*
    const ref = new Date(afterLocal);
    const y = ref.getUTCFullYear(), mo = ref.getUTCMonth(), d = ref.getUTCDate();
    const atTime = (yy, mm, dd) => Date.UTC(yy, mm, dd, time.h, time.min, 0, 0);
    const toUtc = (localMs) => new Date(localMs - offset);

    switch (schedule.frequency) {
        case 'hourly': {
            const step = Number(schedule.interval_hours) * HOUR;
            if (!(step > 0)) return null;
            // Anchored on today's time_of_day, repeating every N hours.
            const anchor = atTime(y, mo, d);
            if (anchor > afterLocal) {
                // Earlier slots today may still be ahead of us.
                const back = Math.floor((anchor - afterLocal - 1) / step);
                return toUtc(anchor - back * step);
            }
            const k = Math.floor((afterLocal - anchor) / step) + 1;
            return toUtc(anchor + k * step);
        }
        case 'daily': {
            let c = atTime(y, mo, d);
            if (c <= afterLocal) c += DAY;
            return toUtc(c);
        }
        case 'weekly': {
            const days = parseWeekdays(schedule.weekdays);
            if (days.length === 0) return null;
            for (let i = 0; i <= 7; i++) {
                const c = atTime(y, mo, d + i);
                if (c > afterLocal && days.includes(new Date(c).getUTCDay())) return toUtc(c);
            }
            return null;
        }
        case 'monthly': {
            const dom = Number(schedule.day_of_month);
            if (!(dom >= 1 && dom <= 31)) return null;
            for (let i = 0; i <= 12; i++) {
                const yy = y + Math.floor((mo + i) / 12);
                const mm = (mo + i) % 12;
                const c = atTime(yy, mm, Math.min(dom, daysInMonth(yy, mm)));
                if (c > afterLocal) return toUtc(c);
            }
            return null;
        }
        default:
            return null;
    }
}

module.exports = { FREQUENCIES, validateSchedule, computeNextRun, parseWeekdays };
