const crypto = require('crypto');
const { query, getPool } = require('../config/db');
const { normalizePhone } = require('../utils/phoneUtils');
const { computeSettlements } = require('./settlementService');

const TYPES = ['credit', 'debit', 'unknown'];
const MAX_SYNC_BATCH = 200;
const SPLIT_CATEGORY = 'Split Settlement';

function httpError(statusCode, message) {
    const err = new Error(message);
    err.statusCode = statusCode;
    return err;
}

const newId = () => crypto.randomBytes(8).toString('hex');
const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const str = (v, max) => {
    if (v === undefined || v === null) return null;
    const s = String(v).trim();
    return s ? s.slice(0, max) : null;
};

function parseDate(v) {
    if (v === undefined || v === null || v === '') return null;
    const d = typeof v === 'number' ? new Date(v) : new Date(String(v));
    if (isNaN(d.getTime())) return null;
    // Reject obviously wrong clocks: more than a day ahead or before 2000.
    if (d.getTime() > Date.now() + 24 * 3600 * 1000 || d.getFullYear() < 2000) return null;
    return d;
}

/**
 * De-duplication key for an SMS. The same SMS read twice (live receiver and a
 * later inbox scan) has the same sender and body and arrives the same day, so
 * it maps to the same key. The day is taken in IST.
 */
function smsHash(userId, sender, body, timestampMs) {
    const day = new Date(Number(timestampMs) + 330 * 60000).toISOString().slice(0, 10);
    const normSender = String(sender || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^[A-Z]{2}(?=[A-Z0-9]{6}$)/, '');
    const normBody = String(body || '').replace(/\s+/g, ' ').trim();
    return crypto.createHash('sha256').update(`${userId}|${normSender}|${normBody}|${day}`).digest('hex');
}

/** "JD-SUTEXB-S" -> "SUTEXB"; "HDFCBK" -> "HDFCBK". */
function senderCode(sender) {
    const parts = String(sender || '').toUpperCase().replace(/[^A-Z0-9-]/g, '').split('-').filter(Boolean);
    if (parts.length >= 2 && parts[0].length === 2) return parts[1];
    return parts[0] || '';
}

// Seconds between two SMS of the same transaction (seen: 1-10 s apart).
const TWIN_WINDOW_SEC = 180;
const SELF_WORDS = /^(you|your|yours|u|self|yourself|me)$/i;
const goodParty = (v) => (v && !SELF_WORDS.test(String(v).trim()) ? v : null);

/** True when two account fragments can be the same account ("7373" vs "373"). */
function sameAccount(a, b) {
    if (!a || !b) return true;
    const x = String(a), y = String(b);
    return x.endsWith(y) || y.endsWith(x);
}

/**
 * Bank name for a new row: what the SMS said, else what this user's other SMS
 * from the same sender code said, else a name made from the code.
 */
async function resolveBankName(userId, sender, given) {
    if (given) return given;
    const code = senderCode(sender);
    if (!code) return null;
    const rows = await query(
        `SELECT bank_name, COUNT(*) n FROM bank_transactions
         WHERE user_id = ? AND bank_name IS NOT NULL AND (sms_sender LIKE ? OR sms_sender = ?)
         GROUP BY bank_name ORDER BY n DESC LIMIT 1`,
        [userId, `%-${code}%`, code]
    );
    if (rows.length) return rows[0].bank_name;
    const m = code.match(/^([A-Z]{3,})(BK|BNK|BANK)$/);
    return m ? `${m[1]} Bank` : code;
}

/**
 * Finds the stored row that the given transaction duplicates: same type and
 * amount within a few minutes, a compatible account, same bank, and reference
 * numbers that do not disagree. Two ref-less SMS are never merged (they can be
 * two real payments of the same amount); likewise a row that already absorbed
 * a twin is not used again.
 */
async function findTwin(userId, t, excludeId = null) {
    const rows = await query(
        `SELECT * FROM bank_transactions
         WHERE user_id = ? AND type = ? AND amount = ? AND merged_sms = 0 AND status = 'classified'
           AND txn_date BETWEEN ? AND ? ${excludeId ? 'AND id <> ?' : ''}`,
        [userId, t.type, t.amount,
            new Date(t.txn_date.getTime() - TWIN_WINDOW_SEC * 1000),
            new Date(t.txn_date.getTime() + TWIN_WINDOW_SEC * 1000),
            ...(excludeId ? [excludeId] : [])]
    );
    const candidates = rows.filter(r => {
        if (!sameAccount(r.account_last4, t.account_last4)) return false;
        if (r.bank_name && t.bank_name && r.bank_name !== t.bank_name) return false;
        const ra = r.reference_no, rb = t.reference_no;
        if (ra && rb) return ra === rb;       // same ref: same transaction
        return Boolean(ra) !== Boolean(rb);   // one SMS with ref, one without
    });
    candidates.sort((a, b) => Math.abs(new Date(a.txn_date) - t.txn_date) - Math.abs(new Date(b.txn_date) - t.txn_date));
    return candidates[0] || null;
}

/** Fills the kept row with the better details of its twin. */
async function absorbTwin(keeper, twin, twinHash) {
    const longer = (a, b) => (!a ? b : !b ? a : (String(b).length > String(a).length ? b : a));
    await query(
        `UPDATE bank_transactions SET
            reference_no = COALESCE(reference_no, ?),
            counterparty = ?,
            account_last4 = ?,
            bank_name = COALESCE(bank_name, ?),
            available_balance = COALESCE(available_balance, ?),
            txn_date = LEAST(txn_date, ?),
            merged_sms = 1, twin_sms_hash = ?
         WHERE id = ? AND user_id = ?`,
        [twin.reference_no || null,
            goodParty(keeper.counterparty) || goodParty(twin.counterparty) || null,
            longer(keeper.account_last4, twin.account_last4) || null,
            twin.bank_name || null,
            twin.available_balance ?? null,
            twin.txn_date,
            twinHash || null,
            keeper.id, keeper.user_id]
    );
}

function format(row, links = null) {
    if (!row) return null;
    const out = {
        id: row.id,
        type: row.type,
        amount: parseFloat(row.amount) || 0,
        account_last4: row.account_last4,
        bank_name: row.bank_name,
        counterparty: row.counterparty,
        reference_no: row.reference_no,
        available_balance: row.available_balance === null ? null : parseFloat(row.available_balance),
        txn_date: new Date(row.txn_date).toISOString(),
        title: row.title,
        description: row.description,
        category: row.category,
        notes: row.notes,
        status: row.status,
        source: row.source,
        sms_sender: row.sms_sender,
        raw_message: row.raw_message,
        linked_person_name: row.linked_person_name,
        linked_group_names: row.linked_group_names,
        is_linked: Boolean(row.linked_person_name),
        reviewed_as: row.reviewed_as || null,
        personal_expense_id: row.personal_expense_id || null,
        created_at: row.created_at,
        updated_at: row.updated_at,
    };
    if (links) out.links = links;
    return out;
}

async function findOwned(userId, id) {
    const rows = await query('SELECT * FROM bank_transactions WHERE id = ? AND user_id = ? LIMIT 1', [id, userId]);
    if (rows.length === 0) throw httpError(404, 'Transaction not found.');
    return rows[0];
}

/** Validates the parsed fields of one transaction (from SMS or manual entry). */
function cleanFields(input, { requireAmount }) {
    let type = String(input.type || 'unknown').toLowerCase();
    if (!TYPES.includes(type)) type = 'unknown';
    const amount = round2(input.amount);
    if (amount < 0 || amount > 1e10) throw httpError(400, 'Invalid amount.');
    if (requireAmount && !(amount > 0)) throw httpError(400, 'Amount must be greater than 0.');
    const last4 = input.account_last4 ? String(input.account_last4).replace(/[^0-9Xx*]/g, '').slice(-4) : null;
    const bal = input.available_balance === undefined || input.available_balance === null || input.available_balance === ''
        ? null : round2(input.available_balance);
    return {
        type,
        amount,
        account_last4: last4 || null,
        bank_name: str(input.bank_name, 60),
        counterparty: str(input.counterparty, 255),
        reference_no: str(input.reference_no, 64),
        available_balance: Number.isFinite(bal) ? bal : null,
    };
}

const BankTransactionService = {
    /**
     * Stores transactions parsed on the device from bank SMS. Duplicates of an
     * SMS already stored are ignored. Returns the newly created rows.
     */
    syncFromSms: async (userId, items) => {
        if (!Array.isArray(items)) throw httpError(400, 'transactions must be an array.');
        if (items.length > MAX_SYNC_BATCH) throw httpError(400, `Send at most ${MAX_SYNC_BATCH} transactions per request.`);

        const created = [];
        let duplicates = 0, rejected = 0, merged = 0;
        for (const item of items) {
            try {
                const body = String(item.sms_body || '');
                const ts = Number(item.sms_timestamp);
                const date = parseDate(ts);
                const digest = String(item.sms_digest || '');
                if ((!body && !/^[a-f0-9]{64}$/.test(digest)) || !date) { rejected++; continue; }

                const f = cleanFields(item, { requireAmount: false });
                // Anything the device could not fully read goes to manual review.
                const status = (f.type === 'unknown' || !(f.amount > 0)) ? 'unclassified' : 'classified';
                if (status === 'unclassified') f.type = 'unknown';
                f.counterparty = goodParty(f.counterparty);
                f.bank_name = await resolveBankName(userId, item.sms_sender, f.bank_name);
                const hash = body ? smsHash(userId, item.sms_sender, body, ts) : digest;

                // Already stored, either as itself or merged into its twin.
                const seen = await query(
                    'SELECT id FROM bank_transactions WHERE user_id = ? AND (sms_hash = ? OR twin_sms_hash = ?) LIMIT 1',
                    [userId, hash, hash]
                );
                if (seen.length) { duplicates++; continue; }

                // Second SMS for a transaction already stored: merge, don't add.
                if (status === 'classified') {
                    const twin = await findTwin(userId, { ...f, txn_date: date });
                    if (twin) {
                        await absorbTwin(twin, { ...f, txn_date: date }, hash);
                        merged++;
                        continue;
                    }
                }

                const id = newId();
                const res = await query(
                    `INSERT IGNORE INTO bank_transactions
                     (id, user_id, type, amount, account_last4, bank_name, counterparty, reference_no, available_balance,
                      txn_date, title, category, status, source, sms_sender, sms_hash, raw_message)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sms', ?, ?, ?)`,
                    [id, userId, f.type, f.amount, f.account_last4, f.bank_name, f.counterparty, f.reference_no,
                        f.available_balance, date, str(item.title, 255), null, status,
                        str(item.sms_sender, 40), hash,
                        // The raw text is kept only when the user has to review it.
                        status === 'unclassified' ? body.slice(0, 1000) : null]
                );
                if (res.affectedRows === 1) created.push(format((await query('SELECT * FROM bank_transactions WHERE id = ?', [id]))[0]));
                else duplicates++;
            } catch (e) {
                if (e.statusCode) { rejected++; continue; }
                throw e;
            }
        }
        return { created, duplicates: duplicates + merged, merged, rejected };
    },

    createManual: async (userId, input) => {
        const f = cleanFields(input, { requireAmount: true });
        if (f.type === 'unknown') throw httpError(400, 'Choose credit or debit.');
        const date = parseDate(input.txn_date) || new Date();
        const id = newId();
        await query(
            `INSERT INTO bank_transactions
             (id, user_id, type, amount, account_last4, bank_name, counterparty, reference_no, txn_date,
              title, description, category, notes, status, source)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'classified', 'manual')`,
            [id, userId, f.type, f.amount, f.account_last4, f.bank_name, f.counterparty, f.reference_no, date,
                str(input.title, 255), str(input.description, 2000), str(input.category, 60), str(input.notes, 2000)]
        );
        return format(await findOwned(userId, id));
    },

    /**
     * History with filters: type, status, category, account, from, to (ISO),
     * q (search), sort (date|amount), order (asc|desc), limit, offset.
     */
    list: async (userId, f = {}) => {
        const where = ['user_id = ?'];
        const params = [userId];
        if (f.type && TYPES.includes(f.type)) { where.push('type = ?'); params.push(f.type); }
        if (f.status === 'classified' || f.status === 'unclassified') { where.push('status = ?'); params.push(f.status); }
        if (f.category) { where.push('category = ?'); params.push(String(f.category)); }
        if (f.account) { where.push('account_last4 = ?'); params.push(String(f.account)); }
        if (f.bank) {
            if (f.bank === '__none') where.push('bank_name IS NULL');
            else { where.push('bank_name = ?'); params.push(String(f.bank)); }
        }
        if (f.linked === 'true') where.push('linked_person_name IS NOT NULL');
        // reviewed=false: still to review (what the bank list shows); reviewed=true: done.
        if (f.reviewed === 'false') where.push('reviewed_as IS NULL');
        else if (f.reviewed === 'true') where.push('reviewed_as IS NOT NULL');
        else if (f.reviewed_as === 'personal' || f.reviewed_as === 'settlement') { where.push('reviewed_as = ?'); params.push(f.reviewed_as); }
        const from = parseDate(f.from), to = f.to ? new Date(String(f.to)) : null;
        if (from) { where.push('txn_date >= ?'); params.push(from); }
        if (to && !isNaN(to.getTime())) { where.push('txn_date < ?'); params.push(to); }
        if (f.q && String(f.q).trim()) {
            const like = `%${String(f.q).trim().slice(0, 100).replace(/[\\%_]/g, m => '\\' + m)}%`;
            where.push(`(title LIKE ? OR description LIKE ? OR counterparty LIKE ? OR category LIKE ? OR notes LIKE ?
                        OR bank_name LIKE ? OR linked_person_name LIKE ? OR linked_group_names LIKE ? OR CAST(amount AS CHAR) LIKE ?)`);
            for (let i = 0; i < 9; i++) params.push(like);
        }
        const sortCol = f.sort === 'amount' ? 'amount' : 'txn_date';
        const order = String(f.order).toLowerCase() === 'asc' ? 'ASC' : 'DESC';
        const limit = Math.min(200, Math.max(1, parseInt(f.limit, 10) || 50));
        const offset = Math.max(0, parseInt(f.offset, 10) || 0);

        const whereSql = where.join(' AND ');
        const [{ total }] = await query(`SELECT COUNT(*) AS total FROM bank_transactions WHERE ${whereSql}`, params);
        // LIMIT/OFFSET are validated integers, inlined because mysql2 execute() rejects them as parameters.
        const rows = await query(
            `SELECT * FROM bank_transactions WHERE ${whereSql} ORDER BY ${sortCol} ${order}, created_at DESC LIMIT ${limit} OFFSET ${offset}`,
            params
        );
        return { items: rows.map(r => format(r)), total: Number(total), limit, offset };
    },

    /** Totals for the dashboard; optional from/to window. */
    summary: async (userId, f = {}) => {
        const where = ['user_id = ?'];
        const params = [userId];
        const from = parseDate(f.from), to = f.to ? new Date(String(f.to)) : null;
        if (from) { where.push('txn_date >= ?'); params.push(from); }
        if (to && !isNaN(to.getTime())) { where.push('txn_date < ?'); params.push(to); }
        // Per-bank totals for the same window (before the bank filter applies).
        const bankRows = await query(
            `SELECT bank_name,
                COALESCE(SUM(CASE WHEN type = 'credit' THEN amount END), 0) AS credit,
                COALESCE(SUM(CASE WHEN type = 'debit' THEN amount END), 0) AS debit,
                COUNT(*) AS n, SUM(reviewed_as IS NULL) AS pending
             FROM bank_transactions WHERE ${where.join(' AND ')}
             GROUP BY bank_name ORDER BY n DESC`,
            params
        );
        if (f.bank) {
            if (f.bank === '__none') where.push('bank_name IS NULL');
            else { where.push('bank_name = ?'); params.push(String(f.bank)); }
        }
        const [s] = await query(
            `SELECT
                COALESCE(SUM(CASE WHEN type = 'credit' THEN amount END), 0) AS total_credit,
                COALESCE(SUM(CASE WHEN type = 'debit' THEN amount END), 0) AS total_debit,
                SUM(type = 'credit') AS credit_count,
                SUM(type = 'debit') AS debit_count,
                SUM(status = 'unclassified' AND reviewed_as IS NULL) AS unclassified_count,
                SUM(reviewed_as IS NULL) AS pending_count,
                SUM(reviewed_as IS NOT NULL) AS reviewed_count,
                COUNT(*) AS total_count
             FROM bank_transactions WHERE ${where.join(' AND ')}`,
            params
        );
        // Latest balance the bank reported, per account (all time).
        const balances = await query(
            `SELECT t.account_last4, t.bank_name, t.available_balance, t.txn_date
             FROM bank_transactions t
             JOIN (SELECT account_last4, MAX(txn_date) AS d FROM bank_transactions
                   WHERE user_id = ? AND available_balance IS NOT NULL AND account_last4 IS NOT NULL
                   GROUP BY account_last4) latest
               ON latest.account_last4 = t.account_last4 AND latest.d = t.txn_date
             WHERE t.user_id = ? AND t.available_balance IS NOT NULL`,
            [userId, userId]
        );
        const credit = round2(s.total_credit), debit = round2(s.total_debit);
        return {
            total_credit: credit,
            total_debit: debit,
            balance: round2(credit - debit), // tracked: credits minus debits in the window
            credit_count: Number(s.credit_count || 0),
            debit_count: Number(s.debit_count || 0),
            unclassified_count: Number(s.unclassified_count || 0),
            total_count: Number(s.total_count || 0),
            pending_count: Number(s.pending_count || 0),
            reviewed_count: Number(s.reviewed_count || 0),
            banks: bankRows.map(b => ({
                bank_name: b.bank_name,
                total_credit: round2(b.credit),
                total_debit: round2(b.debit),
                count: Number(b.n || 0),
                pending_count: Number(b.pending || 0),
            })),
            accounts: balances.map(b => ({
                account_last4: b.account_last4,
                bank_name: b.bank_name,
                available_balance: parseFloat(b.available_balance),
                as_of: new Date(b.txn_date).toISOString(),
            })),
        };
    },

    get: async (userId, id) => {
        const row = await findOwned(userId, id);
        const links = await query(
            `SELECT l.*, gm.name AS member_name, gm.expense_amount, gm.paid_amount, gm.is_paid, g.name AS group_name
             FROM bank_transaction_links l
             LEFT JOIN group_members gm ON gm.id = l.group_member_id
             LEFT JOIN \`groups\` g ON g.id = gm.group_id
             WHERE l.transaction_id = ? AND l.user_id = ?`,
            [id, userId]
        );
        return format(row, links.map(l => ({
            group_member_id: l.group_member_id,
            member_name: l.member_name,
            group_name: l.group_name,
            amount_applied: parseFloat(l.amount_applied),
            now_paid: Boolean(l.is_paid),
            now_remaining: l.is_paid ? 0 : round2((parseFloat(l.expense_amount) || 0) - (parseFloat(l.paid_amount) || 0)),
        })));
    },

    update: async (userId, id, input) => {
        const row = await findOwned(userId, id);
        const sets = [], params = [];
        const set = (col, val) => { sets.push(`\`${col}\` = ?`); params.push(val); };

        for (const [key, max] of [['title', 255], ['description', 2000], ['category', 60], ['notes', 2000], ['counterparty', 255]]) {
            if (input[key] !== undefined) set(key, str(input[key], max));
        }
        let type = row.type, amount = parseFloat(row.amount);
        if (input.type !== undefined) {
            if (!['credit', 'debit'].includes(input.type)) throw httpError(400, 'type must be credit or debit.');
            if (row.linked_person_name && input.type !== row.type) throw httpError(400, 'Unlink this payment from the split before changing its type.');
            type = input.type; set('type', type);
        }
        if (input.amount !== undefined) {
            if (row.linked_person_name) throw httpError(400, 'Unlink this payment from the split before changing its amount.');
            amount = round2(input.amount);
            if (!(amount > 0)) throw httpError(400, 'Amount must be greater than 0.');
            set('amount', amount);
        }
        if (input.txn_date !== undefined) {
            const d = parseDate(input.txn_date);
            if (!d) throw httpError(400, 'Invalid date.');
            set('txn_date', d);
        }
        if (input.account_last4 !== undefined) set('account_last4', input.account_last4 ? String(input.account_last4).replace(/[^0-9]/g, '').slice(-4) || null : null);

        // Reviewing an unclassified SMS: once it has a type and amount it counts.
        if (row.status === 'unclassified' && type !== 'unknown' && amount > 0) {
            set('status', 'classified');
            set('raw_message', null);
        }
        if (sets.length > 0) {
            params.push(id, userId);
            await query(`UPDATE bank_transactions SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`, params);
        }
        return BankTransactionService.get(userId, id);
    },

    /**
     * Deletes a transaction. A linked credit is unlinked first (its split
     * payments become pending again) unless keepSettlement is true, in which
     * case the people stay paid and only the bank record goes. A personal
     * expense made from it is kept.
     */
    remove: async (userId, id, { keepSettlement = false } = {}) => {
        const row = await findOwned(userId, id);
        if (row.linked_person_name && !keepSettlement) await BankTransactionService.unlink(userId, id);
        await query('DELETE FROM bank_transaction_links WHERE transaction_id = ? AND user_id = ?', [id, userId]);
        await query('DELETE FROM bank_transactions WHERE id = ? AND user_id = ?', [id, userId]);
        return true;
    },

    /** Deletes several transactions (same rules as remove). */
    removeMany: async (userId, ids, opts = {}) => {
        if (!Array.isArray(ids) || ids.length === 0) throw httpError(400, 'Choose transactions to delete.');
        if (ids.length > 200) throw httpError(400, 'Delete at most 200 at a time.');
        let deleted = 0;
        for (const id of [...new Set(ids.map(String))]) {
            try { await BankTransactionService.remove(userId, id, opts); deleted++; }
            catch (e) { if (e.statusCode !== 404) throw e; }
        }
        return { deleted };
    },

    /**
     * Reviews a transaction as the user's own spending or income: it is saved
     * in Personal Expenses (already paid, since the bank moved the money) and
     * hidden from the bank list.
     */
    markPersonal: async (userId, id, input = {}) => {
        const row = await findOwned(userId, id);
        if (row.reviewed_as) throw httpError(400, 'This transaction is already reviewed. Undo that first.');
        if (row.linked_person_name) throw httpError(400, 'This payment is linked to a split. Unlink it first.');
        if (row.status === 'unclassified' || !['credit', 'debit'].includes(row.type) || !(parseFloat(row.amount) > 0)) {
            throw httpError(400, 'Set credit/debit and the amount first.');
        }
        const title = str(input.title, 255) || row.title || (row.counterparty
            ? (row.type === 'credit' ? `From ${row.counterparty}` : `To ${row.counterparty}`).slice(0, 255)
            : (row.type === 'credit' ? 'Money received' : 'Money spent'));
        const category = str(input.category, 60) || row.category || 'General';
        const description = input.description !== undefined ? (str(input.description, 2000) || '') : (row.description || '');
        const peId = newId();

        const conn = await getPool().getConnection();
        try {
            await conn.beginTransaction();
            const [[locked]] = await conn.query('SELECT reviewed_as FROM bank_transactions WHERE id = ? AND user_id = ? FOR UPDATE', [id, userId]);
            if (!locked || locked.reviewed_as) throw httpError(400, 'This transaction is already reviewed.');
            await conn.query(
                `INSERT INTO personal_expenses (id, user_id, name, amount, category, date, is_spent, description, is_paid)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`,
                [peId, userId, title, round2(row.amount), category, new Date(row.txn_date), row.type === 'debit' ? 1 : 0, description]
            );
            await conn.query(
                `UPDATE bank_transactions SET reviewed_as = 'personal', personal_expense_id = ?, title = ?, category = ?, description = ?
                 WHERE id = ? AND user_id = ?`,
                [peId, title, category, description || null, id, userId]
            );
            await conn.commit();
        } catch (e) {
            await conn.rollback().catch(() => { });
            throw e;
        } finally {
            conn.release();
        }
        return BankTransactionService.get(userId, id);
    },

    /**
     * Undoes a review so the transaction shows in the bank list again:
     * removes the personal expense it created, or unlinks a settlement.
     */
    unreview: async (userId, id) => {
        const row = await findOwned(userId, id);
        if (row.reviewed_as === 'settlement' || row.linked_person_name) return BankTransactionService.unlink(userId, id);
        if (row.personal_expense_id) {
            await query('DELETE FROM personal_expenses WHERE id = ? AND user_id = ?', [row.personal_expense_id, userId]);
        }
        await query('UPDATE bank_transactions SET reviewed_as = NULL, personal_expense_id = NULL WHERE id = ? AND user_id = ?', [id, userId]);
        return BankTransactionService.get(userId, id);
    },

    /**
     * People who owe the user, with each unpaid split item, for linking a
     * credit. Ranked so the likeliest payer comes first.
     */
    linkCandidates: async (userId, id) => {
        const row = await findOwned(userId, id);
        const amount = parseFloat(row.amount);
        const counterparty = String(row.counterparty || '').toLowerCase();
        const settlements = await computeSettlements(userId);

        const people = settlements
            .map(s => ({
                person_id: s.id,
                name: s.name,
                phone: s.phone,
                total_pending: round2(s.details.filter(d => d.amount > 0).reduce((a, d) => a + d.amount, 0)),
                items: s.details.filter(d => d.amount > 0).map(d => ({
                    group_member_id: d.transaction_id,
                    group_name: d.name,
                    remaining: round2(d.amount),
                })),
            }))
            .filter(p => p.items.length > 0);

        const score = (p) => {
            let sc = 0;
            const first = String(p.name || '').toLowerCase().split(/\s+/)[0];
            if (counterparty && first && first.length > 2 && counterparty.includes(first)) sc += 10;
            if (Math.abs(p.total_pending - amount) < 0.01) sc += 6;
            if (p.items.some(i => Math.abs(i.remaining - amount) < 0.01)) sc += 5;
            return sc;
        };
        people.forEach(p => { p.match_score = score(p); });
        people.sort((a, b) => b.match_score - a.match_score || b.total_pending - a.total_pending);
        return { amount, people };
    },

    /**
     * Applies a credit to the chosen split items, in the order given. Items it
     * fully covers become Paid; the last one may be part-paid. Everything is
     * one DB transaction, so a failure changes nothing.
     */
    link: async (userId, id, memberIds) => {
        if (!Array.isArray(memberIds) || memberIds.length === 0) throw httpError(400, 'Choose at least one pending payment.');
        const ids = [...new Set(memberIds.map(String))].slice(0, 50);

        const row = await findOwned(userId, id);
        if (row.type !== 'credit') throw httpError(400, 'Only a credit (money received) can be linked to a split.');
        if (row.linked_person_name) throw httpError(400, 'This payment is already linked. Unlink it first.');
        if (row.reviewed_as === 'personal') throw httpError(400, 'This is saved as a personal expense. Undo that first.');

        // Only items where someone owes *this* user are allowed.
        const { people } = await BankTransactionService.linkCandidates(userId, id);
        const allowed = new Map();
        for (const p of people) for (const it of p.items) allowed.set(String(it.group_member_id), { ...it, person: p });
        const notAllowed = ids.filter(m => !allowed.has(m));
        if (notAllowed.length) throw httpError(400, 'Some selected payments are not pending payments owed to you.');

        let left = round2(row.amount);
        const conn = await getPool().getConnection();
        const applied = [];
        try {
            await conn.beginTransaction();
            for (const memberId of ids) {
                if (left <= 0.009) break;
                const [[m]] = await conn.query('SELECT * FROM group_members WHERE id = ? FOR UPDATE', [memberId]);
                if (!m || m.is_paid) continue;
                const expense = parseFloat(m.expense_amount) || 0;
                const prevPaid = parseFloat(m.paid_amount) || 0;
                const remaining = round2(expense - prevPaid);
                if (remaining <= 0) continue;
                const apply = round2(Math.min(remaining, left));
                const newPaid = round2(prevPaid + apply);
                const full = newPaid >= expense - 0.009;
                await conn.query('UPDATE group_members SET paid_amount = ?, is_paid = ? WHERE id = ?',
                    [full ? expense : newPaid, full ? 1 : 0, memberId]);
                await conn.query(
                    `INSERT INTO bank_transaction_links (id, transaction_id, user_id, group_member_id, amount_applied, prev_paid_amount, prev_is_paid)
                     VALUES (?, ?, ?, ?, ?, ?, ?)`,
                    [newId(), id, userId, memberId, apply, prevPaid, m.is_paid ? 1 : 0]
                );
                left = round2(left - apply);
                applied.push({ memberId, apply, full, remainingAfter: full ? 0 : round2(expense - newPaid), info: allowed.get(memberId) });
            }
            if (applied.length === 0) throw httpError(400, 'Those payments are already settled.');

            const personNames = [...new Set(applied.map(a => a.info.person.name))];
            const groupNames = [...new Set(applied.map(a => a.info.group_name))];
            await conn.query(
                `UPDATE bank_transactions SET linked_person_name = ?, linked_group_names = ?, reviewed_as = 'settlement',
                    category = COALESCE(category, ?), title = COALESCE(title, ?)
                 WHERE id = ? AND user_id = ?`,
                [personNames.join(', ').slice(0, 255), groupNames.join(', '), SPLIT_CATEGORY,
                    `Received from ${personNames.join(', ')}`.slice(0, 255), id, userId]
            );
            await conn.commit();
        } catch (e) {
            await conn.rollback().catch(() => { });
            throw e;
        } finally {
            conn.release();
        }

        // Settlement notes, best effort (outside the money transaction).
        try {
            const SettlementNoteModel = require('../models/settlementNoteModel');
            const acct = row.account_last4 ? ` (A/c XX${row.account_last4})` : '';
            for (const a of applied) {
                const phone = normalizePhone(a.info.person.phone);
                if (!phone) continue;
                await SettlementNoteModel.create({
                    user_id: userId, person_phone: phone, amount: a.apply, group_member_id: a.memberId,
                    note: a.full
                        ? `₹${a.apply} received in bank${acct} for ${a.info.group_name}. Fully paid.`
                        : `₹${a.apply} received in bank${acct} for ${a.info.group_name} · ₹${a.remainingAfter} remaining`,
                });
            }
        } catch (e) {
            console.error('Could not save bank-link notes:', e.message);
        }

        const result = await BankTransactionService.get(userId, id);
        result.unapplied_amount = left;
        return result;
    },

    /** Reverses a link: takes the applied amounts back off the split items. */
    unlink: async (userId, id) => {
        await findOwned(userId, id);
        const conn = await getPool().getConnection();
        try {
            await conn.beginTransaction();
            const [links] = await conn.query('SELECT * FROM bank_transaction_links WHERE transaction_id = ? AND user_id = ?', [id, userId]);
            for (const l of links) {
                const [[m]] = await conn.query('SELECT * FROM group_members WHERE id = ? FOR UPDATE', [l.group_member_id]);
                if (!m) continue;
                const expense = parseFloat(m.expense_amount) || 0;
                const paid = round2(Math.max(0, (parseFloat(m.paid_amount) || 0) - parseFloat(l.amount_applied)));
                // Stays Paid only if it was already Paid before this link.
                const isPaid = l.prev_is_paid ? 1 : (paid >= expense - 0.009 && expense > 0 ? 1 : 0);
                await conn.query('UPDATE group_members SET paid_amount = ?, is_paid = ? WHERE id = ?', [paid, isPaid, m.id]);
            }
            await conn.query('DELETE FROM bank_transaction_links WHERE transaction_id = ? AND user_id = ?', [id, userId]);
            await conn.query(
                `UPDATE bank_transactions SET linked_person_name = NULL, linked_group_names = NULL, reviewed_as = NULL,
                    category = IF(category = ?, NULL, category) WHERE id = ? AND user_id = ?`,
                [SPLIT_CATEGORY, id, userId]
            );
            await conn.commit();
        } catch (e) {
            await conn.rollback().catch(() => { });
            throw e;
        } finally {
            conn.release();
        }
        // Settlement notes written by the link are kept as history.
        return BankTransactionService.get(userId, id);
    },

    /**
     * Merges twin SMS rows already stored for a user. Keeps the row that was
     * reviewed/linked (else the earlier one) and deletes the other. Returns
     * { merged, bankFilled, partyCleared }.
     */
    dedupeExisting: async (userId) => {
        let merged = 0;
        const rows = await query(
            `SELECT * FROM bank_transactions WHERE user_id = ? AND status = 'classified' AND merged_sms = 0
             ORDER BY txn_date ASC, created_at ASC`, [userId]);
        const gone = new Set();
        for (const r of rows) {
            if (gone.has(r.id)) continue;
            const [cur] = await query('SELECT * FROM bank_transactions WHERE id = ?', [r.id]);
            if (!cur || cur.merged_sms) continue;
            const twin = await findTwin(userId, { ...cur, amount: cur.amount, txn_date: new Date(cur.txn_date) }, cur.id);
            if (!twin) continue;
            const busy = (x) => x.reviewed_as || x.linked_person_name;
            if (busy(cur) && busy(twin)) continue; // both reviewed: leave for the user
            const keepTwin = busy(twin) && !busy(cur);
            const keeper = keepTwin ? twin : cur, drop = keepTwin ? cur : twin;
            await absorbTwin(keeper, { ...drop, txn_date: new Date(drop.txn_date) }, drop.sms_hash);
            await query('DELETE FROM bank_transactions WHERE id = ? AND user_id = ?', [drop.id, userId]);
            gone.add(drop.id);
            merged++;
        }
        // Bank names for rows saved without one, learned from the same sender code.
        let bankFilled = 0;
        const missing = await query('SELECT id, sms_sender FROM bank_transactions WHERE user_id = ? AND bank_name IS NULL AND sms_sender IS NOT NULL', [userId]);
        for (const m of missing) {
            const name = await resolveBankName(userId, m.sms_sender, null);
            if (name) { await query('UPDATE bank_transactions SET bank_name = ? WHERE id = ?', [name, m.id]); bankFilled++; }
        }
        const cleared = await query(
            `UPDATE bank_transactions SET counterparty = NULL
             WHERE user_id = ? AND LOWER(TRIM(counterparty)) IN ('you','your','yours','u','self','yourself','me')`, [userId]);
        return { merged, bankFilled, partyCleared: cleared.affectedRows || 0 };
    },

    _smsHash: smsHash,
    _senderCode: senderCode,
};

module.exports = BankTransactionService;
