const PDFDocument = require('pdfkit');
const UserService = require('./userService');
const UserModel = require('../models/userModel');
const { computeSettlements } = require('./settlementService');

// Same validated chart palette as the app (light mode).
const C = {
    spent: '#257DE0',
    received: '#F47230',
    text: '#1D3A44',
    sub: '#5E7A81',
    grid: '#E3ECEC',
    track: '#EEF3F3',
    brand: '#A855F7',
};

// Built-in PDF fonts have no ₹ glyph, so amounts print as "Rs".
const rs = (v) => `Rs ${Math.round(Number(v) || 0).toLocaleString('en-IN')}`;
const monthKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

/**
 * Collects everything the statement shows for the last `months` months.
 */
async function collect(userId, months) {
    const user = await UserModel.findById(userId);
    if (!user) {
        const err = new Error('User not found.');
        err.statusCode = 404;
        throw err;
    }

    const now = new Date();
    const keys = [];
    for (let i = months - 1; i >= 0; i--) {
        keys.push(monthKey(new Date(now.getFullYear(), now.getMonth() - i, 1)));
    }

    const [allStats, settlements, ...details] = await Promise.all([
        UserService.getMonthlyStats(userId),
        computeSettlements(userId),
        ...keys.map(k => UserService.getMonthlyDetails(userId, k)),
    ]);

    const byKey = Object.fromEntries(allStats.map(s => [s.month, s]));
    const monthly = keys.map(k => {
        const d = new Date(`${k}-01T00:00:00`);
        const s = byKey[k] || { spent: 0, received: 0 };
        return {
            key: k,
            label: d.toLocaleString('en-US', { month: 'short' }) + ` '${String(d.getFullYear()).slice(2)}`,
            spent: s.spent || 0,
            received: s.received || 0,
        };
    });

    const transactions = details.flat().sort((a, b) => new Date(b.date) - new Date(a.date));
    const categories = {};
    for (const t of transactions) {
        if (t.type !== 'Sent') continue;
        const c = t.category || (t.group_id ? 'Group Split' : 'General');
        categories[c] = (categories[c] || 0) + (Number(t.amount) || 0);
    }

    return { user, monthly, transactions, categories, settlements, from: keys[0], to: keys[keys.length - 1] };
}

function drawHeader(doc, data) {
    const { user } = data;
    doc.rect(0, 0, doc.page.width, 90).fill(C.brand);
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(22).text('SplitEase Statement', 40, 26);
    doc.font('Helvetica').fontSize(10)
        .text(`${user.full_name || user.username}  ·  ${user.mobile_number || ''}`, 40, 56)
        .text(`Period: ${data.from} to ${data.to}   ·   Generated: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}`, 40, 70);
    doc.fillColor(C.text);
    doc.y = 110;
}

function sectionTitle(doc, title) {
    if (doc.y > doc.page.height - 140) doc.addPage();
    doc.moveDown(0.6);
    doc.font('Helvetica-Bold').fontSize(13).fillColor(C.text).text(title, 40);
    doc.moveDown(0.4);
}

function drawSummary(doc, data) {
    const spent = data.monthly.reduce((a, m) => a + m.spent, 0);
    const received = data.monthly.reduce((a, m) => a + m.received, 0);
    const owedToMe = data.settlements.reduce((a, s) => a + (s.net_total > 0 ? s.net_total : 0), 0);
    const iOwe = data.settlements.reduce((a, s) => a + (s.net_total < 0 ? -s.net_total : 0), 0);
    const tiles = [
        ['Total spent', rs(spent)],
        ['Total received', rs(received)],
        ['Net', (received - spent < 0 ? '-' : '') + rs(Math.abs(received - spent))],
        ['Others owe you', rs(owedToMe)],
        ['You owe', rs(iOwe)],
    ];
    const w = (doc.page.width - 80 - 4 * 8) / 5;
    const y = doc.y;
    tiles.forEach(([label, value], i) => {
        const x = 40 + i * (w + 8);
        doc.roundedRect(x, y, w, 52, 8).fill('#F3FBFB');
        doc.fillColor(C.sub).font('Helvetica').fontSize(8).text(label, x + 8, y + 9, { width: w - 16 });
        doc.fillColor(C.text).font('Helvetica-Bold').fontSize(12).text(value, x + 8, y + 25, { width: w - 16 });
    });
    doc.y = y + 64;
}

/** Grouped bars: Spent vs Received per month, one shared axis. */
function drawMonthlyChart(doc, data) {
    sectionTitle(doc, 'Monthly spending vs received');
    const left = 70, right = doc.page.width - 40, top = doc.y + 18, h = 150;
    const max = Math.max(1, ...data.monthly.flatMap(m => [m.spent, m.received]));

    // Legend
    let lx = 40;
    const ly = doc.y;
    for (const [label, color] of [['Spent', C.spent], ['Received', C.received]]) {
        doc.roundedRect(lx, ly + 2, 9, 9, 2).fill(color);
        doc.fillColor(C.text).font('Helvetica').fontSize(9).text(label, lx + 13, ly + 1, { lineBreak: false });
        lx += 80;
    }

    // Grid + axis labels
    doc.font('Helvetica').fontSize(7);
    for (const f of [0, 0.5, 1]) {
        const y = top + h - h * f;
        doc.moveTo(left, y).lineTo(right, y).lineWidth(0.5).strokeColor(C.grid).stroke();
        doc.fillColor(C.sub).text(rs(max * f), 30, y - 4, { width: left - 34, align: 'right' });
    }

    const slot = (right - left) / data.monthly.length;
    const bw = Math.min(16, slot / 3);
    data.monthly.forEach((m, i) => {
        const cx = left + slot * i + slot / 2;
        const bars = [[m.spent, C.spent, cx - bw - 1], [m.received, C.received, cx + 1]];
        for (const [v, color, x] of bars) {
            const bh = v > 0 ? Math.max(1.5, (v / max) * h) : 0;
            if (bh > 0) doc.rect(x, top + h - bh, bw, bh).fill(color);
        }
        doc.fillColor(C.sub).fontSize(7.5).text(m.label, cx - slot / 2, top + h + 5, { width: slot, align: 'center' });
        // Values as text (the chart is never colour-only)
        doc.fillColor(C.text).fontSize(6.5)
            .text(`${Math.round(m.spent)} / ${Math.round(m.received)}`, cx - slot / 2, top + h + 15, { width: slot, align: 'center' });
    });
    doc.y = top + h + 32;
}

/** Horizontal bars sorted by amount; long tail folds into "Other". */
function drawCategoryChart(doc, data) {
    const entries = Object.entries(data.categories).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
    if (entries.length === 0) return;
    sectionTitle(doc, 'Spending by category');
    let rows = entries;
    if (entries.length > 8) {
        rows = [...entries.slice(0, 7), ['Other', entries.slice(7).reduce((a, [, v]) => a + v, 0)]];
    }
    const total = entries.reduce((a, [, v]) => a + v, 0);
    const max = rows[0][1];
    const labelW = 110, barX = 40 + labelW, barW = doc.page.width - 40 - barX - 110;
    for (const [name, v] of rows) {
        if (doc.y > doc.page.height - 60) doc.addPage();
        const y = doc.y;
        doc.fillColor(C.text).font('Helvetica').fontSize(9).text(name, 40, y, { width: labelW - 8, ellipsis: true, lineBreak: false });
        doc.roundedRect(barX, y + 1, barW, 8, 4).fill(C.track);
        doc.roundedRect(barX, y + 1, Math.max(4, (v / max) * barW), 8, 4).fill(C.spent);
        doc.fillColor(C.text).font('Helvetica-Bold').fontSize(9)
            .text(`${rs(v)}  (${Math.round((v / total) * 100)}%)`, barX + barW + 8, y, { width: 100, lineBreak: false });
        doc.y = y + 18;
    }
}

function table(doc, columns, rows) {
    const drawHead = () => {
        const y = doc.y;
        doc.rect(40, y, doc.page.width - 80, 18).fill('#F3FBFB');
        let x = 44;
        doc.fillColor(C.sub).font('Helvetica-Bold').fontSize(8);
        for (const c of columns) {
            doc.text(c.title, x, y + 5, { width: c.width - 6, align: c.align || 'left', lineBreak: false });
            x += c.width;
        }
        doc.y = y + 20;
    };
    drawHead();
    doc.font('Helvetica').fontSize(8.5);
    for (const r of rows) {
        if (doc.y > doc.page.height - 50) { doc.addPage(); doc.y = 40; drawHead(); doc.font('Helvetica').fontSize(8.5); }
        const y = doc.y;
        let x = 44;
        columns.forEach((c, i) => {
            doc.fillColor(c.color ? c.color(r) : C.text)
                .text(String(r[i] ?? ''), x, y, { width: c.width - 6, align: c.align || 'left', ellipsis: true, lineBreak: false });
            x += c.width;
        });
        doc.moveTo(40, y + 13).lineTo(doc.page.width - 40, y + 13).lineWidth(0.3).strokeColor(C.grid).stroke();
        doc.y = y + 16;
    }
}

function drawBalances(doc, data) {
    const active = data.settlements.filter(s => Math.abs(s.net_total) > 0.01);
    if (active.length === 0) return;
    sectionTitle(doc, 'Outstanding balances');
    table(doc, [
        { title: 'Person', width: 200 },
        { title: 'They owe you', width: 100, align: 'right' },
        { title: 'You owe them', width: 100, align: 'right' },
        { title: 'Net', width: 115, align: 'right', color: r => (r[4] > 0 ? '#1CB0A0' : '#EF4444') },
    ], active.map(s => [s.name, rs(s.to_receive), rs(s.to_send),
        (s.net_total > 0 ? 'Gets ' : 'Gives ') + rs(Math.abs(s.net_total)), s.net_total]));
}

function drawTransactions(doc, data) {
    sectionTitle(doc, `Transactions (${data.transactions.length})`);
    if (data.transactions.length === 0) {
        doc.font('Helvetica').fontSize(10).fillColor(C.sub).text('No transactions in this period.', 40);
        return;
    }
    table(doc, [
        { title: 'Date', width: 70 },
        { title: 'Description', width: 150 },
        { title: 'With', width: 95 },
        { title: 'Category', width: 75 },
        { title: 'Status', width: 45 },
        { title: 'Amount', width: 80, align: 'right', color: r => (r[6] === 'Sent' ? C.spent : C.received) },
    ], data.transactions.map(t => [
        new Date(t.date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit', timeZone: 'Asia/Kolkata' }),
        t.name,
        t.other_party || '',
        t.category || '',
        t.is_paid ? 'Paid' : 'Pending',
        (t.type === 'Sent' ? '- ' : '+ ') + rs(t.amount),
        t.type,
    ]));
}

const StatementService = {
    /** Builds the statement PDF for the last `months` months. Returns { buffer, fileName }. */
    buildPdf: async (userId, months = 6) => {
        const n = Math.min(24, Math.max(1, parseInt(months, 10) || 6));
        const data = await collect(userId, n);

        const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: 'SplitEase Statement' } });
        const chunks = [];
        doc.on('data', c => chunks.push(c));
        const done = new Promise((resolve, reject) => { doc.on('end', resolve); doc.on('error', reject); });

        drawHeader(doc, data);
        drawSummary(doc, data);
        drawMonthlyChart(doc, data);
        drawCategoryChart(doc, data);
        drawBalances(doc, data);
        drawTransactions(doc, data);
        doc.end();
        await done;

        const safeName = String(data.user.full_name || 'statement').replace(/[^a-z0-9]+/gi, '_').slice(0, 40);
        return { buffer: Buffer.concat(chunks), fileName: `SplitEase_${safeName}_${data.from}_to_${data.to}.pdf`, months: n };
    },
};

module.exports = StatementService;
