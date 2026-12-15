const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('failed expense writes roll back on the same connection', async () => {
    const events = [];
    const connection = {
        beginTransaction() { events.push('begin'); },
        execute() { events.push('write'); throw Error('write failed'); },
        rollback() { events.push('rollback'); },
        release() { events.push('release'); }
    };
    const db = load('config/db', {
        dotenv: {config() {}},
        'mysql2/promise': {createPool: () => ({getConnection: () => connection})}
    });
    await assert.rejects(db.transaction(() => db.query('test')), /write failed/);
    assert.deepEqual(events, ['begin','write','rollback','release']);
});

test('OTP is purpose-bound, single-use and never stored as plain text', async () => {
    const user = { id: 'u', email: 'test@example.test', email_verified: true };
    const auth = load('services/authService', {
        dotenv: {config() {}},
        '../utils/otpStore': {generateOtp: () => '123456'},
        '../utils/emailService': {sendOtpEmail: async () => {}},
        '../models/userModel': {
            findByEmail: async () => user,
            updateById: async (_, data) => Object.assign(user, data)
        },
        '../config/db': {query: async (_, [,digest]) => {
            if (user.otp_code !== digest) return {affectedRows:0};
            user.otp_code = null;
            return {affectedRows:1};
        }}
    }, {process:{env:{JWT_SECRET:'test-only'}}});
    await auth.loginOtpRequest(user.email);
    assert.notEqual(user.otp_code, '123456');
    await assert.rejects(auth.verifyEmail(user.email, '123456'), /Invalid or expired/);
    await auth.loginOtpVerify(user.email, '123456');
    await assert.rejects(auth.loginOtpVerify(user.email, '123456'), /Invalid or expired/);
});

// Load real handlers with isolated storage, timers and network boundaries.
function load(file, mocks, globals = {}) {
    const source = require.resolve('../src/' + file);
    const local = require('node:module').createRequire(source);
    const mod = { exports: {} };
    vm.runInNewContext(fs.readFileSync(source, 'utf8'), {
        module: mod, exports: mod.exports, __dirname: path.dirname(source),
        require: id => mocks[id] ?? local(id), console, process, Buffer, AbortSignal,
        setTimeout, clearTimeout, ...globals
    }, { filename: source });
    return mod.exports;
}

test('restore and retry without polling from a phone', async () => {
    const timers = [], sockets = [];
    let attempts = 0;
    const service = load('services/whatsappService', {
        fs: {
            existsSync: () => true, readdirSync: () => [], readFileSync: () => '{"user":{"phone":"123"}}',
            writeFileSync() {}, renameSync() {}, rmSync() {}
        },
        baileys: {
            delay: async () => {}, DisconnectReason: { loggedOut: 401 },
            async useMultiFileAuthState() {
                if (++attempts === 2) throw Error('temporary failure');
                return { state: {}, saveCreds() {} };
            },
            fetchLatestBaileysVersion: async () => ({ version: [1] }),
            default() {
                const socket = { ev: new EventEmitter() };
                sockets.push(socket);
                return socket;
            },
        },
        '../models/whatsappGroupMessageModel': {},
        './whatsappArchiveService': { attach() {} }
    }, { setTimeout(fn) { timers.push(fn); return fn; }, clearTimeout() {} });
    await service.restoreSessions();
    sockets[0].ev.emit('connection.update', { connection: 'open' });
    sockets[0].ev.emit('connection.update', { connection: 'close' });
    for (let i = 0; i < 2; i++) {
        timers.shift()();
        await new Promise(setImmediate);
    }
    assert.equal(sockets.length, 2);
    sockets[1].ev.emit('connection.update', { connection: 'open' });
    assert.equal(service.getStatus('user').status, 'connected');
    sockets[1].ev.emit('connection.update', { connection: 'close', lastDisconnect: {error: {output: {statusCode: 401}}} });
    assert.equal(timers.length, 0);
});

test('archive reconciles live, delayed, duplicate and history revokes per account', async () => {
    const messages = new Map(), pending = new Set();
    const archive = load('models/whatsappArchiveModel', { '../config/db': {
        rawQuery: async () => {},
        async query(sql, args) {
            const key = args[0] + ':' + args[1];
            if (sql.includes('INSERT IGNORE INTO wa_messages')) {
                messages.set(args[0] + ':' + args[2], { text: args[7], deleted: false });
            } else if (sql.includes('INSERT IGNORE INTO wa_pending')) pending.add(key);
            else if (sql.includes('UPDATE wa_messages m JOIN')) {
                if (!messages.has(key) || !pending.has(key)) return { affectedRows: 0 };
                messages.get(key).deleted = true;
            } else if (sql.includes('DELETE FROM wa_pending')) pending.delete(key);
            return { affectedRows: 1 };
        }
    } });
    const service = load('services/whatsappArchiveService', {
        '../models/whatsappArchiveModel': archive, fs: { existsSync: () => true }
    });
    const socket = { ev: new EventEmitter() };
    service.attach(socket, 'u');
    const key = {id:'abc',remoteJid:'123@s.whatsapp.net'};
    const revoke = {messageStubType: require('baileys').WAMessageStubType.REVOKE, message:null};
    const emit = (name, data) => socket.ev.listeners(name)[0](data);
    await emit('messages.update', [{ key, update: revoke }]);
    await archive.insertMessage({userId:'other',waMessageId:key.id,text:'other'});
    await emit('messaging-history.set', {messages:[{key, message:{conversation:'hello'}}]});
    assert.deepEqual(messages.get('u:abc'), {text:'hello',deleted:true});
    assert.equal(messages.get('other:abc').deleted, false);
    key.id = 'second';
    await emit('messages.upsert', {type:'notify', messages:[{key,message:{conversation:'live'}}]});
    await emit('messages.update', [{key,update:revoke},{key,update:revoke}]);
    assert.deepEqual(messages.get('u:second'), {text:'live',deleted:true});
});

for (const [total, count] of [[400,6],[300,3],[0.02,2],[1,7]]) {
    test('calculate then save ' + total + ' among ' + count, async () => {
        const group = load('services/groupService', {
            '../models/groupModel': {create: async data => data, addMember: async data => data},
            '../models/userModel': {}, '../utils/imgbb': {}, '../utils/imageUtils': {},
            '../config/db': {transaction: fn => fn()}
        });
        group.getGroupDetails = async () => ({members:[]});
        const api = load('controllers/splitController', {
            '../services/groupService':group, '../services/achievementsService':{trackAction: async()=>[]}
        });
        const members = Array.from({length:count}, (_,i)=>String(i+1));
        const body = {total_amount:total, members, payments:{1:total},group_id:'g',expense_name:'bill'};
        const res = {status(code){this.code=code;return this;},json(data){this.data=data;}};
        await api.calculateSplit({body},res);
        body.transactions = res.data.transactions;
        assert.ok(body.transactions.length);
        await api.updateSplit({body,user:{id:'u'}},res);
        assert.equal(res.data.saved_subgroups.group.total_amount,total);
        body.transactions[0].amount = -1;
        await api.updateSplit({body},res);
        assert.equal(res.code,400);
    });
}
