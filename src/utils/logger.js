const fs = require('fs');
const path = require('path');
const winston = require('winston');
require('winston-daily-rotate-file');

const logDir = path.join(__dirname, '../../logs');
if (!fs.existsSync(logDir)) {
    fs.mkdirSync(logDir);
}

const stripBase64 = (obj) => {
    if (!obj || typeof obj !== 'object') return obj;
    try {
        if (Array.isArray(obj)) return obj.map(stripBase64);
        const newObj = { ...obj };
        for (const key in newObj) {
            if (typeof key === 'string' && key.toLowerCase().includes('base64')) {
                newObj[key] = '[STRIPPED DATA]';
            } else if (newObj[key] && typeof newObj[key] === 'object') {
                newObj[key] = stripBase64(newObj[key]);
            }
        }
        return newObj;
    } catch (e) {
        return '[Serialization Error]';
    }
};

const logger = winston.createLogger({
    level: 'info',
    format: winston.format.combine(
        winston.format.timestamp({
            format: 'YYYY-MM-DD HH:mm:ss'
        }),
        winston.format.printf(info => `[${info.timestamp}] ${info.level.toUpperCase()}: ${info.message}`)
    ),
    transports: [
        new winston.transports.DailyRotateFile({
            filename: path.join(logDir, 'server-%DATE%.log'),
            datePattern: 'YYYY-MM-DD',
            zippedArchive: true,
            maxSize: '20m',
            maxFiles: '14d',
            format: winston.format.combine(
                winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
                winston.format.printf(info => `[${info.timestamp}] ${info.level.toUpperCase()}: ${info.message}`)
            )
        })
    ]
});

// Override console methods to capture all terminal logs
const originalLog = console.log.bind(console);
const originalError = console.error.bind(console);
const originalWarn = console.warn.bind(console);
const originalInfo = console.info.bind(console);

const formatArgs = (args) => {
    return args.map(a => {
        if (typeof a === 'object') {
            try {
                return JSON.stringify(stripBase64(a));
            } catch (e) {
                return '[Unstringifiable Object]';
            }
        }
        let str = String(a);
        if (str.length > 500 && (str.includes('base64') || str.includes('data:image'))) {
            str = str.replace(/data:image\/[^;]+;base64,[^"\s]*/g, '[STRIPPED_BASE64]');
        }
        return str;
    }).join(' ');
};

console.log = function (...args) {
    logger.info(formatArgs(args));
    originalLog(...args);
};

console.error = function (...args) {
    logger.error(formatArgs(args));
    originalError(...args);
};

console.warn = function (...args) {
    logger.warn(formatArgs(args));
    originalWarn(...args);
};

console.info = function (...args) {
    logger.info(formatArgs(args));
    originalInfo(...args);
};

module.exports = logger;
