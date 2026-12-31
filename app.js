const express = require('express');
const session = require('express-session');
const MySQLStore = require('express-mysql-session')(session);
const helmet = require('helmet');
const path = require('path');
const fs = require('fs');
const config = require('./config');
const database = require('./database/init');
const {
    exposeUser
} = require('./middleware/auth');
const helpers = require('./utils/helpers');
const notifications = require('./services/notificationService');
const escalationService = require('./services/escalationService');
const routineService = require('./services/routineService');

process.on('uncaughtException', (err) => {
    console.error('CRITICAL UNCAUGHT EXCEPTION (Server kept running):', err);
});
process.on('unhandledRejection', (reason, promise) => {
    console.error('CRITICAL UNHANDLED REJECTION (Server kept running):', reason);
});

async function start() {
    await database.init();
    fs.mkdirSync(config.uploadDir, {
        recursive: true
    });
    const webApp = express();
    if (config.cookieSecure) webApp.set('trust proxy', 1);
    webApp.set('view engine', 'ejs');
    webApp.set('views', path.join(config.root, 'views'));
    webApp.use(helmet({
        contentSecurityPolicy: false
    }));
    webApp.use(express.urlencoded({
        extended: false,
        limit: '10mb'
    }));
    webApp.use(express.json({
        limit: '10mb'
    }));
    webApp.use(express.text({
        limit: '10mb'
    }));
    webApp.use(express.static(path.join(config.root, 'public'), {
        setHeaders: (res, filePath) => {
            if (filePath.endsWith('manifest.json')) {
                res.setHeader('Content-Type', 'application/manifest+json');
            }
            if (filePath.endsWith('sw.js')) {
                res.setHeader('Service-Worker-Allowed', '/');
                res.setHeader('Cache-Control', 'no-cache');
            }
        }
    }));
    const ONE_MONTH_MS = 30 * 24 * 60 * 60 * 1000; // 30 days (1 month) in milliseconds
    const sessionOptions = {
        ...config.mysql,
        clearExpired: true,
        checkExpirationInterval: 900000, // Clean expired sessions every 15 mins
        expiration: ONE_MONTH_MS, // Keep sessions valid in DB for 30 days
        schema: {
            tableName: (config.tablePrefix || 'uno_') + 'sessions',
            columnNames: {
                session_id: 'session_id',
                expires: 'expires',
                data: 'data'
            }
        }
    };
    webApp.use(session({
        store: new MySQLStore(sessionOptions),
        secret: config.sessionSecret,
        resave: false,
        saveUninitialized: false,
        rolling: true, // Renews cookie expiration on every user request
        cookie: {
            httpOnly: true,
            sameSite: 'lax',
            secure: config.cookieSecure,
            maxAge: ONE_MONTH_MS // 30 days (1 month)
        }
    }));
    webApp.use(exposeUser);
    webApp.use(require('./middleware/audit'));
    webApp.use(async (req, res, next) => {
        try {
            Object.assign(res.locals, helpers);
            if (req.session.user) {
                notifications.syncOverdue().catch(e => console.error('Background syncOverdue error:', e));
                notifications.checkTaskReminders().catch(e => console.error('Background checkTaskReminders error:', e));
                const unreadRow = await database.db.prepare('SELECT COUNT(*) count FROM notifications WHERE user_id=? AND is_read=0').get(req.session.user.id);
                res.locals.unread = unreadRow ? unreadRow.count : 0;
            } else {
                res.locals.unread = 0;
            }
            next();
        } catch (e) {
            next(e);
        }
    });
    webApp.use(require('./routes/audit'));
    webApp.use('/api/chat', require('./routes/aiRoutes'));
    
    // Prevent aggressive caching of HTML pages & JSON APIs in WebViews/browsers
    webApp.use((req, res, next) => {
        if (
            req.path.includes('/api/') ||
            req.path.includes('/tasks/api/') ||
            req.xhr ||
            req.headers['x-requested-with'] === 'XMLHttpRequest' ||
            req.headers.accept?.includes('application/json') ||
            (req.method === 'GET' && req.headers.accept?.includes('text/html'))
        ) {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
            res.setHeader('Pragma', 'no-cache');
            res.setHeader('Expires', '0');
        }
        next();
    });

    // Central Platform Super Admin Panel
    webApp.use('/superadmin', require('./routes/superAdminRoutes'));

    webApp.use(require('./routes'));
    webApp.use((req, res) => {
        const isApi = req.xhr || (req.headers && req.headers.accept && req.headers.accept.includes('json')) || req.path.includes('/api/') || req.path.startsWith('/api');
        if (isApi) {
            return res.status(404).json({ success: false, message: `Route not found: ${req.method} ${req.originalUrl || req.url}` });
        }
        return res.status(404).render('error', {
            message: 'Page not found'
        });
    });
    webApp.use((err, req, res, next) => {
        console.error(err);
        const isApi = req.xhr || (req.headers && req.headers.accept && req.headers.accept.includes('json')) || (req.path && req.path.includes('/api/')) || (req.originalUrl && req.originalUrl.includes('/api/'));
        if (isApi) {
            return res.status(500).json({ success: false, message: err.message || 'Internal server error' });
        }
        res.status(500).render('error', {
            message: err.message || 'Something went wrong'
        });
    });

    const server = await new Promise((resolve, reject) => {
        const instance = webApp.listen(config.port);
        instance.once('listening', () => resolve(instance));
        instance.once('error', reject);
    });
    console.log(`TVA running at http://localhost:${config.port}`);

    // Background reminder, smart escalation radar & daily routine scheduler - runs every 60 seconds (1 minute)
    setInterval(() => {
        routineService.syncDailyRoutines().catch(e => console.error('Scheduler syncDailyRoutines error:', e));
        notifications.checkTaskReminders().catch(e => console.error('Scheduler checkTaskReminders error:', e));
        escalationService.checkSmartEscalations().catch(e => console.error('Scheduler checkSmartEscalations error:', e));
    }, 60 * 1000);
    // Initial check on server launch after 3 seconds
    setTimeout(() => {
        routineService.syncDailyRoutines().catch(e => console.error('Initial syncDailyRoutines error:', e));
        notifications.checkTaskReminders().catch(e => console.error('Initial checkTaskReminders error:', e));
        escalationService.checkSmartEscalations({ force: true }).catch(e => console.error('Initial checkSmartEscalations error:', e));
    }, 3000);

    return {
        webApp,
        server
    };
}
if (require.main === module) start().catch(error => {
    console.error('Startup failed:', error);
    process.exitCode = 1;
});
module.exports = {
    start
};