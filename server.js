const logger = require('./src/utils/logger'); // MUST BE AT THE VERY TOP to catch all logs
require('dotenv').config();
if (!process.env.JWT_SECRET?.trim()) throw new Error('JWT_SECRET is required');
const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');

require('dotenv').config();

const authRoutes = require('./src/routes/authRoutes');
const userRoutes = require('./src/routes/userRoutes');
const adminRoutes = require('./src/routes/adminRoutes');
const groupRoutes = require('./src/routes/groupRoutes');
const whatsappRoutes = require('./src/routes/whatsappRoutes');
const achievementsRoutes = require('./src/routes/achievementsRoutes');
const splitRoutes = require('./src/routes/splitRoutes');
const settlementRoutes = require('./src/routes/settlementRoutes');
const reminderRoutes = require('./src/routes/reminderRoutes');
const statementRoutes = require('./src/routes/statementRoutes');
const bankTransactionRoutes = require('./src/routes/bankTransactionRoutes');
const emailRoutes = require('./src/routes/emailRoutes');
const WhatsAppService = require('./src/services/whatsappService');

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(cors());
app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true, limit: '5mb' }));

app.use((req, res, next) => {
    const start = Date.now();
    res.once('finish', () => {
        console.log(req.method, req.route?.path || 'request', res.statusCode, Date.now() - start, 'ms');
    });
    next();
});

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/user', userRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/groups', groupRoutes);
app.use('/api/whatsapp', whatsappRoutes);
app.use('/api/achievements', achievementsRoutes);
app.use('/api/split', splitRoutes);
app.use('/api/settlement', settlementRoutes);
app.use('/api/reminders', reminderRoutes);
app.use('/api/statement', statementRoutes);
app.use('/api/transactions', bankTransactionRoutes);
app.use('/api/email', emailRoutes);

// Static files (logo and web pages)
app.use(express.static('public'));
app.use('/logo.png', express.static('logo.png')); // Serve logo from root

// Web Routes
app.get('/privacy', (req, res) => res.sendFile(path.join(__dirname, 'public/privacy.html')));
app.get('/dashboard', (req, res) => res.sendFile(path.join(__dirname, 'public/dashboard.html')));
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public/admin.html')));

// Root redirect or health check
app.get('/', (req, res) => {
    // If index.html exists in public, express.static will handle it for '/', 
    // but we can explicitly serve it if needed or return JSON for API users.
    if (fs.existsSync(path.join(__dirname, 'public/index.html'))) {
        return res.sendFile(path.join(__dirname, 'public/index.html'));
    }
    res.json({ success: true, message: 'Split Expense API is running🚀' });
});

// 404 handler
app.use((req, res) => {
    res.status(404).json({ success: false, message: 'Route not found' });
});

// Error handler
app.use((err, req, res, next) => {
    console.error('Unhandled error:', err);
    res.status(500).json({ success: false, message: 'Internal server error' });
});

// Start server and initialize database
const initializeDatabase = require('./src/scripts/init_mysql');

initializeDatabase()
    .then(() => {
        console.log('✅ Database verified and ready.');
    })
    .catch((err) => {
        console.error('⚠️ Database initialization warning (check .env credentials):', err.message);
    })
    .finally(() => {
        app.listen(PORT, () => {
            console.log(`\n🚀 Split Expense API running on http://localhost:${PORT}`);
            console.log(`📋 Auth endpoints:   http://localhost:${PORT}/api/auth`);
            console.log(`📋 User endpoints:   http://localhost:${PORT}/api/user`);
            console.log(`📋 Admin endpoints:  http://localhost:${PORT}/api/admin`);
            console.log(`📋 Group endpoints:  http://localhost:${PORT}/api/groups`);
            console.log(`📋 Split endpoints:  http://localhost:${PORT}/api/split`);
            console.log(`📋 WhatsApp endpoints: http://localhost:${PORT}/api/whatsapp`);
            console.log(`📋 Email endpoints:    http://localhost:${PORT}/api/email\n`);

            // Start background process for scheduled notifications (every 60 seconds)
            const NotificationService = require('./src/services/notificationService');
            setInterval(() => {
                NotificationService.processScheduledNotifications();
            }, 60 * 1000);

            // Scheduled WhatsApp payment reminders (skipped automatically once settled)
            const ReminderService = require('./src/services/reminderService');
            setInterval(() => {
                ReminderService.processDue();
            }, 60 * 1000);

            // Restore WhatsApp sessions on startup
            WhatsAppService.restoreSessions().catch(err => {
                console.error('❌ Failed to restore WhatsApp sessions:', err);
            });
        });
    });
