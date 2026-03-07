const IMGBB_API_KEY = 'd5cacdf5d16c4f01cf6b5159d6d5051f';
const IMGBB_UPLOAD_URL = 'https://api.imgbb.com/1/upload';

const uploadToImgbb = async (fileBuffer, fileName) => {
    try {
        const formData = new FormData();
        formData.append('key', IMGBB_API_KEY);
        formData.append('image', fileBuffer.toString('base64'));
        formData.append('name', fileName);

        const response = await fetch(IMGBB_UPLOAD_URL, {
            method: 'POST',
            body: formData,
        });

        const result = await response.json();

        if (result.success) {
            return {
                url: result.data.url,
                delete_url: result.data.delete_url,
                display_url: result.data.display_url,
            };
        } else {
            console.error('ImgBB Upload Error:', result);
            throw new Error(result.error?.message || 'ImgBB upload failed');
        }
    } catch (error) {
        console.error('Error in uploadToImgbb:', error);
        throw error;
    }
};

module.exports = { uploadToImgbb };
