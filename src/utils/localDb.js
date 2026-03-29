const fs = require('fs');
const path = require('path');

const DB_DIR = path.join(__dirname, '../../database');

const LocalDb = {
    _cache: {},

    loadCollection(name) {
        // Return from cache if available
        if (this._cache[name]) {
            return this._cache[name];
        }

        // Simple filename mapping
        const filenameMap = {
            'users': 'User.json',
            'Users': 'User.json',
            'groups': 'group.json',
            'group_members': 'Grroup_member.json',
            'Notifications': 'Notifications.json',
            'achievements': 'Achievements.json',
            'user_achievements': 'user_achievements.json',
            'OTPs': 'OTPs.json'
        };

        const filename = filenameMap[name] || `${name}.json`;
        const filePath = path.join(DB_DIR, filename);

        if (!fs.existsSync(filePath)) {
            this._cache[name] = [];
            return [];
        }

        try {
            const data = fs.readFileSync(filePath, 'utf8');
            const parsed = JSON.parse(data || '[]');
            this._cache[name] = parsed;
            return parsed;
        } catch (e) {
            console.error(`Error loading collection ${name}:`, e.message);
            this._cache[name] = [];
            return [];
        }
    },

    saveCollection(name, data) {
        // Update cache
        this._cache[name] = data;

        const filenameMap = {
            'users': 'User.json',
            'Users': 'User.json',
            'groups': 'group.json',
            'group_members': 'Grroup_member.json',
            'Notifications': 'Notifications.json',
            'achievements': 'Achievements.json',
            'user_achievements': 'user_achievements.json',
            'OTPs': 'OTPs.json'
        };

        const filename = filenameMap[name] || `${name}.json`;
        const filePath = path.join(DB_DIR, filename);
        
        fs.writeFileSync(filePath, JSON.stringify(data, null, 4), 'utf8');
    },

    // Mock Appwrite Databases service
    listDocuments: async (dbId, collectionId, queries = []) => {
        let documents = LocalDb.loadCollection(collectionId);

        // Apply queries
        for (const q of queries) {
            if (typeof q === 'function') {
                documents = q(documents);
            }
        }

        return {
            total: documents.length,
            documents: documents
        };
    },

    getDocument: async (dbId, collectionId, documentId) => {
        const documents = LocalDb.loadCollection(collectionId);
        const doc = documents.find(d => d.$id === documentId || d.id === documentId);
        if (!doc) {
            const err = new Error('Document not found');
            err.code = 404;
            throw err;
        }
        return doc;
    },

    createDocument: async (dbId, collectionId, documentId, data) => {
        const documents = LocalDb.loadCollection(collectionId);
        
        // Convert string booleans to actual booleans
        const processedData = { ...data };
        ['is_paid', 'is_registered'].forEach(key => {
            if (processedData[key] === 'true') processedData[key] = true;
            if (processedData[key] === 'false') processedData[key] = false;
        });

        const newDoc = {
            ...processedData,
            $id: documentId === 'unique()' ? Math.random().toString(36).substr(2, 9) : documentId,
            $createdAt: new Date().toISOString(),
            $updatedAt: new Date().toISOString()
        };
        documents.push(newDoc);
        LocalDb.saveCollection(collectionId, documents);
        return newDoc;
    },

    updateDocument: async (dbId, collectionId, documentId, data) => {
        const documents = LocalDb.loadCollection(collectionId);
        const index = documents.findIndex(d => d.$id === documentId || d.id === documentId);
        if (index === -1) {
            const err = new Error('Document not found');
            err.code = 404;
            throw err;
        }
        
        // Convert string booleans to actual booleans
        const processedData = { ...data };
        ['is_paid', 'is_registered'].forEach(key => {
            if (processedData[key] === 'true') processedData[key] = true;
            if (processedData[key] === 'false') processedData[key] = false;
        });

        documents[index] = {
            ...documents[index],
            ...processedData,
            $updatedAt: new Date().toISOString()
        };
        
        LocalDb.saveCollection(collectionId, documents);
        return documents[index];
    },

    deleteDocument: async (dbId, collectionId, documentId) => {
        let documents = LocalDb.loadCollection(collectionId);
        const initialLength = documents.length;
        documents = documents.filter(d => d.$id !== documentId && d.id !== documentId);
        
        if (documents.length === initialLength) {
            const err = new Error('Document not found');
            err.code = 404;
            throw err;
        }
        
        LocalDb.saveCollection(collectionId, documents);
        return {};
    }
};

// Mock Appwrite Query object
const Query = {
    equal: (key, value) => (docs) => docs.filter(doc => {
        if (Array.isArray(value)) {
            return value.includes(doc[key]);
        }
        return doc[key] === value;
    }),
    or: (queries) => (docs) => {
        // This is a bit complex as Appwrite's or takes multiple query objects
        // We evaluate each query on the full list and then union the results
        const results = new Set();
        for (const q of queries) {
            const filtered = q(docs);
            filtered.forEach(d => results.add(d));
        }
        return Array.from(results);
    },
    limit: (n) => (docs) => docs.slice(0, n),
    orderDesc: (key) => (docs) => [...docs].sort((a, b) => {
        if (a[key] < b[key]) return 1;
        if (a[key] > b[key]) return -1;
        return 0;
    }),
    orderAsc: (key) => (docs) => [...docs].sort((a, b) => {
        if (a[key] > b[key]) return 1;
        if (a[key] < b[key]) return -1;
        return 0;
    }),
    greaterThan: (key, value) => (docs) => docs.filter(doc => doc[key] > value),
    lessThanEqual: (key, value) => (docs) => docs.filter(doc => doc[key] <= value)
};

const ID = {
    unique: () => 'unique()'
};

module.exports = { LocalDb, Query, ID };
