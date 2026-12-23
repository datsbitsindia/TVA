const multer = require('multer');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const fs = require('fs');

const tempUploadDir = path.join(os.tmpdir(), 'tva-chat-uploads');
fs.mkdirSync(tempUploadDir, { recursive: true });

const ALLOWED_EXT_RE = /\.(pdf|png|jpe?g|webp|gif|bmp|docx?|xlsx?|pptx?|csv|txt|zip|rar|mp4|mov|webm|m4v|mkv|avi)$/i;

const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        fs.mkdirSync(tempUploadDir, { recursive: true });
        cb(null, tempUploadDir);
    },
    filename: (req, file, cb) => {
        cb(null, `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${path.extname(file.originalname || '')}`);
    }
});

module.exports = multer({
    storage,
    limits: {
        fileSize: 50 * 1024 * 1024, // Up to 50 MB (video limit); controller validates 10 MB for photos & docs
        files: 5
    },
    fileFilter: (req, file, cb) => {
        const mime = String(file.mimetype || '').toLowerCase();
        const ok = ALLOWED_EXT_RE.test(file.originalname || '') || mime.startsWith('image/') || mime.startsWith('video/');
        cb(ok ? null : new Error('Unsupported file type. Allowed: Photos (10MB), Videos (50MB), Documents (10MB).'), ok);
    }
});
