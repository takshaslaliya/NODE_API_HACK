const logger = require('./src/utils/logger'); // MUST BE AT THE VERY TOP to catch all logs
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
const WhatsAppService = require('./src/services/whatsappService');

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use((req, res, next) => {
    const start = Date.now();
    const originalJson = res.json.bind(res);

    // Log request
    console.log(`\n📥 ${req.method} ${req.originalUrl}`);
    if (req.body && Object.keys(req.body).length > 0) {
        const logBody = { ...req.body };
        if (logBody.password) logBody.password = '***';
        if (logBody.old_password) logBody.old_password = '***';
        if (logBody.new_password) logBody.new_password = '***';
        console.log('   Body:', logBody);
    }

    // Intercept response to log it
    res.json = (body) => {
        const duration = Date.now() - start;
        const status = res.statusCode;
        const icon = status < 400 ? '✅' : '❌';
        console.log(`${icon} ${status} (${duration}ms)`, body);
        return originalJson(body);
    };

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

// Start server and expose via ngrok
app.listen(PORT, () => {
    console.log(`\n🚀 Split Expense API running on http://localhost:${PORT}`);
    console.log(`📋 Auth endpoints:   http://localhost:${PORT}/api/auth`);
    console.log(`📋 User endpoints:   http://localhost:${PORT}/api/user`);
    console.log(`📋 Admin endpoints:  http://localhost:${PORT}/api/admin`);
    console.log(`📋 Group endpoints:  http://localhost:${PORT}/api/groups`);
    console.log(`📋 Split endpoints:  http://localhost:${PORT}/api/split`);
    console.log(`📋 WhatsApp endpoints: http://localhost:${PORT}/api/whatsapp\n`);

    // Start background process for scheduled notifications (every 60 seconds)
    const NotificationService = require('./src/services/notificationService');
    setInterval(() => {
        NotificationService.processScheduledNotifications();
    }, 60 * 1000);

    // Restore WhatsApp sessions on startup
    WhatsAppService.restoreSessions().catch(err => {
        console.error('❌ Failed to restore WhatsApp sessions:', err);
    });
});
