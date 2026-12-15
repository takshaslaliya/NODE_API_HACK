const mysql = require('mysql2/promise');
require('dotenv').config();

const dbConfig = {
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT || '3306', 10),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'split_expense_db',
    waitForConnections: true,
    connectionLimit: 15,
    queueLimit: 0,
    decimalNumbers: true,
    timezone: '+00:00'
};

let pool = null;
const { AsyncLocalStorage } = require('node:async_hooks');
const transactions = new AsyncLocalStorage();

async function transaction(work) {
    const connection = await getPool().getConnection();
    try {
        await connection.beginTransaction();
        const result = await transactions.run(connection, work);
        await connection.commit();
        return result;
    } catch (error) {
        await connection.rollback();
        throw error;
    } finally {
        connection.release();
    }
}

function getPool() {
    if (!pool) {
        pool = mysql.createPool(dbConfig);
    }
    return pool;
}

/**
 * Execute parameterized query with pool
 */
async function query(sql, params = []) {
    const p = transactions.getStore() || getPool();
    const [results] = await p.execute(sql, params);
    return results;
}

/**
 * Execute raw query (for multiple statements or DDL)
 */
async function rawQuery(sql, params = []) {
    const p = transactions.getStore() || getPool();
    const [results] = await p.query(sql, params);
    return results;
}

/**
 * Health check to verify DB connection
 */
async function healthCheck() {
    try {
        const p = transactions.getStore() || getPool();
        const [rows] = await p.query('SELECT 1 as is_alive');
        return rows[0].is_alive === 1;
    } catch (err) {
        console.error('❌ MySQL Connection error:', err.message);
        return false;
    }
}

module.exports = {
    transaction,
    getPool,
    query,
    rawQuery,
    healthCheck,
    dbConfig
};
