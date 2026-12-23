const crypto = require('crypto');
const path = require('path');
const { v2: cloudinary } = require('cloudinary');
const config = require('../config');

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp)$/i;
const VIDEO_EXT_RE = /\.(mp4|mov|webm|m4v|mkv|avi)$/i;
const DOC_EXT_RE = /\.(pdf|docx?|xlsx?|pptx?|csv|txt|zip|rar)$/i;

const MAX_BYTES = {
    image: 10 * 1024 * 1024,    // 10 MB (Cloudinary Free max image)
    video: 50 * 1024 * 1024,    // 50 MB (User limit, under 100 MB Cloudinary Free video limit)
    document: 10 * 1024 * 1024  // 10 MB (Cloudinary Free max raw/document)
};

function isConfigured() {
    const cfg = config.cloudinary || {};
    return Boolean(cfg.cloudName && cfg.apiKey && cfg.apiSecret);
}

function getClient() {
    if (!isConfigured()) {
        throw new Error('Media storage service is not configured. Please contact administrator.');
    }
    cloudinary.config({
        cloud_name: config.cloudinary.cloudName,
        api_key: config.cloudinary.apiKey,
        api_secret: config.cloudinary.apiSecret,
        secure: true
    });
    return cloudinary;
}

/**
 * Classify uploaded file into image | video | document and enforce per-type size limits.
 */
function classifyAndValidateFile(file) {
    if (!file || !file.originalname) {
        throw new Error('Invalid uploaded file.');
    }
    const ext = path.extname(file.originalname || '').toLowerCase();
    const mime = String(file.mimetype || '').toLowerCase();

    let fileType = null;
    if (IMAGE_EXT_RE.test(ext) || mime.startsWith('image/')) {
        fileType = 'image';
    } else if (VIDEO_EXT_RE.test(ext) || mime.startsWith('video/')) {
        fileType = 'video';
    } else if (DOC_EXT_RE.test(ext)) {
        fileType = 'document';
    }

    if (!fileType) {
        throw new Error(`Unsupported file type "${file.originalname}". Allowed: Photos (PNG/JPG/WEBP/GIF), Videos (MP4/MOV/WEBM), Documents (PDF/DOC/XLS/PPT/CSV/TXT/ZIP).`);
    }

    const maxBytes = MAX_BYTES[fileType];
    if (Number(file.size || 0) > maxBytes) {
        const maxMb = Math.round(maxBytes / (1024 * 1024));
        const label = fileType === 'image' ? 'Photo' : fileType === 'video' ? 'Video' : 'Document';
        throw new Error(`${label} "${file.originalname}" exceeds the ${maxMb} MB limit.`);
    }

    return { fileType, maxBytes, ext };
}

function getCloudinaryResourceType(fileType) {
    if (fileType === 'image') return 'image';
    if (fileType === 'video') return 'video';
    return 'raw';
}

/**
 * Upload a staged local file to Cloudinary organized by org/task/type.
 */
async function uploadTaskAttachment(file, { orgId = 1, taskId = 0, isHd = false } = {}) {
    const { fileType, ext } = classifyAndValidateFile(file);
    const client = getClient();
    const resourceType = getCloudinaryResourceType(fileType);

    const uniqueId = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
    const safePublicId = resourceType === 'raw' && ext ? `${uniqueId}${ext}` : uniqueId;
    const folder = `tva/org_${Number(orgId) || 1}/tasks/task_${Number(taskId) || 0}/${fileType}s`;

    const options = {
        folder,
        public_id: safePublicId,
        resource_type: resourceType,
        use_filename: false,
        unique_filename: false
    };

    if (!isHd) {
        if (fileType === 'image' && ext !== '.gif') {
            options.transformation = [
                { width: 1920, height: 1920, crop: 'limit', quality: 'auto:good' }
            ];
        } else if (fileType === 'video') {
            options.transformation = [
                { width: 1280, height: 1280, crop: 'limit', quality: 'auto:good' }
            ];
        }
    }

    const useLarge = fileType === 'video' && Number(file.size || 0) > 20 * 1024 * 1024;
    const result = useLarge
        ? await new Promise((resolve, reject) => {
            client.uploader.upload_large(file.path, { ...options, chunk_size: 6 * 1024 * 1024 }, (err, res) => {
                if (err) reject(err);
                else resolve(res);
            });
        })
        : await client.uploader.upload(file.path, options);

    return {
        fileType,
        mimeType: file.mimetype || '',
        fileSize: Number(result.bytes || file.size || 0),
        publicId: result.public_id,
        url: result.secure_url || result.url,
        resourceType,
        isHd: isHd ? 1 : 0
    };
}

/**
 * Remove an attachment from Cloudinary safely (non-fatal if missing).
 */
async function deleteAsset(publicId, fileType) {
    if (!publicId || !isConfigured()) return;
    try {
        const client = getClient();
        const resourceType = getCloudinaryResourceType(fileType);
        await client.uploader.destroy(publicId, { resource_type: resourceType, invalidate: true });
    } catch (err) {
        console.error('Cloudinary delete warning:', err.message);
    }
}

/**
 * Build a server-side signed Cloudinary download URL (required for PDF/ZIP/raw ACL bypass).
 */
function getSignedDownloadUrl(attachment) {
    if (!attachment || !attachment.cloudinary_public_id || !isConfigured()) return null;
    const client = getClient();
    const resourceType = getCloudinaryResourceType(attachment.file_type);
    let format = '';
    if (resourceType !== 'raw' && attachment.cloudinary_url) {
        try {
            format = path.extname(new URL(attachment.cloudinary_url).pathname).replace('.', '');
        } catch (e) {}
    }
    return client.utils.private_download_url(attachment.cloudinary_public_id, format, {
        resource_type: resourceType,
        type: 'upload',
        expires_at: Math.floor(Date.now() / 1000) + 300
    });
}

/**
 * Resolve best server-side fetch URL for an attachment.
 */
function getFetchUrl(attachment) {
    if (!attachment) return null;
    if (attachment.file_type === 'document') {
        return getSignedDownloadUrl(attachment) || attachment.cloudinary_url || null;
    }
    return attachment.cloudinary_url || getSignedDownloadUrl(attachment) || null;
}

module.exports = {
    MAX_BYTES,
    isConfigured,
    classifyAndValidateFile,
    uploadTaskAttachment,
    deleteAsset,
    getSignedDownloadUrl,
    getFetchUrl
};
