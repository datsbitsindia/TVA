const fs = require('fs');
const path = require('path');
const { db } = require('../database/init');

let messaging = null;
let initAttempted = false;

function initFirebase() {
    if (initAttempted) return messaging;
    initAttempted = true;

    let appMod, msgMod;
    try {
        appMod = require('firebase-admin/app');
        msgMod = require('firebase-admin/messaging');
    } catch (err) {
        console.warn('[FCM] firebase-admin package not installed yet:', err.message);
        return null;
    }

    try {
        if (appMod.getApps().length > 0) {
            messaging = msgMod.getMessaging();
            return messaging;
        }

        let serviceAccount = null;
        if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
            serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
        } else {
            const keyPath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH
                || path.join(__dirname, '..', 'firebase-service-account.json');
            if (fs.existsSync(keyPath)) {
                serviceAccount = JSON.parse(fs.readFileSync(keyPath, 'utf8'));
            }
        }

        if (!serviceAccount) {
            console.warn('[FCM] Service account JSON not found. Background push notifications disabled.');
            return null;
        }

        appMod.initializeApp({
            credential: appMod.cert(serviceAccount)
        });
        messaging = msgMod.getMessaging();
        console.log('[FCM] Firebase Admin initialized for project:', serviceAccount.project_id);
        return messaging;
    } catch (err) {
        console.error('[FCM] Initialization failed:', err.message);
        return null;
    }
}

async function registerToken(userId, token, platform = 'android') {
    const cleanToken = String(token || '').trim();
    const uid = Number(userId);
    if (!uid || !cleanToken) return false;

    await db.prepare(`
        INSERT INTO fcm_tokens (user_id, token, platform)
        VALUES (?, ?, ?)
        ON DUPLICATE KEY UPDATE
            user_id = VALUES(user_id),
            platform = VALUES(platform),
            updated_at = NOW()
    `).run(uid, cleanToken, String(platform || 'android').slice(0, 32));
    return true;
}

async function unregisterToken(userId, token) {
    const cleanToken = String(token || '').trim();
    const uid = Number(userId);
    if (!cleanToken) return false;
    if (uid) {
        await db.prepare('DELETE FROM fcm_tokens WHERE token=? AND user_id=?').run(cleanToken, uid);
    } else {
        await db.prepare('DELETE FROM fcm_tokens WHERE token=?').run(cleanToken);
    }
    return true;
}

async function sendPushToUser(userId, { notifId = 0, title = 'TVA', body = '', link = '/notifications' } = {}) {
    const msgClient = initFirebase();
    if (!msgClient) return;

    const uid = Number(userId);
    const cleanBody = String(body || '').trim();
    if (!uid || !cleanBody) return;

    try {
        const rows = await db.prepare('SELECT token FROM fcm_tokens WHERE user_id=?').all(uid);
        if (!rows || rows.length === 0) return;

        const tokens = rows.map(r => r.token).filter(Boolean);
        if (tokens.length === 0) return;

        const payload = {
            tokens,
            notification: {
                title: String(title || 'TVA'),
                body: cleanBody
            },
            data: {
                notif_id: String(notifId || 0),
                title: String(title || 'TVA'),
                message: cleanBody,
                link: String(link || '/notifications')
            },
            android: {
                priority: 'high',
                notification: {
                    channelId: 'tva_notifications',
                    sound: 'default',
                    icon: 'ic_notification',
                    color: '#3b68b7'
                }
            }
        };

        const response = await msgClient.sendEachForMulticast(payload);
        if (response.failureCount > 0) {
            const staleTokens = [];
            response.responses.forEach((resp, idx) => {
                if (!resp.success && resp.error) {
                    const code = resp.error.code || '';
                    if (
                        code === 'messaging/registration-token-not-registered' ||
                        code === 'messaging/invalid-registration-token'
                    ) {
                        staleTokens.push(tokens[idx]);
                    }
                }
            });
            for (const badToken of staleTokens) {
                try {
                    await db.prepare('DELETE FROM fcm_tokens WHERE token=?').run(badToken);
                } catch (_) {}
            }
        }
    } catch (err) {
        console.error('[FCM] Push error for user', uid, err.message);
    }
}

module.exports = {
    initFirebase,
    registerToken,
    unregisterToken,
    sendPushToUser
};
