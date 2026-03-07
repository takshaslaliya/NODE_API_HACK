const imageCache = new Map();

/**
 * Helper to convert image URL to base64 with in-memory caching
 */
const urlToBase64 = async (url) => {
    if (!url) return '';

    // Check cache first
    if (imageCache.has(url)) {
        return imageCache.get(url);
    }

    try {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);

        const arrayBuffer = await response.arrayBuffer();
        const buffer = Buffer.from(arrayBuffer);
        const base64 = `data:${response.headers.get('content-type')};base64,${buffer.toString('base64')}`;

        // Save to cache
        imageCache.set(url, base64);

        // Limit cache size to prevent memory leaks (keep last 100 images)
        if (imageCache.size > 100) {
            const firstKey = imageCache.keys().next().value;
            imageCache.delete(firstKey);
        }

        return base64;
    } catch (error) {
        // console.error('Error converting URL to base64:', error);
        return '';
    }
};

module.exports = { urlToBase64 };
