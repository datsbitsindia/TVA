const path = require('path');
const fs = require('fs');
const { Readable } = require('stream');
const {
    db,
    createTaskAtomic
} = require('../database/init');
const activity = require('../services/activityService');
const notifications = require('../services/notificationService');
const routineService = require('../services/routineService');
const escalationService = require('../services/escalationService');
const departmentAccessService = require('../services/departmentAccessService');
const cloudinaryService = require('../services/cloudinaryService');
const config = require('../config');

function formatTaskStatusLabel(raw) {
    const s = String(raw ?? '').trim().toLowerCase();
    if (s === '3' || s === 'cancelled' || s === 'closed') return 'Closed';
    return raw;
}

const baseQuery = `
    SELECT t.*,
        COALESCE(
            (SELECT name FROM priorities WHERE id = t.priority_id LIMIT 1),
            (SELECT name FROM priorities WHERE normalized_name = LOWER(t.priority) COLLATE utf8mb4_unicode_ci LIMIT 1),
            t.priority, 'Medium'
        ) AS priority,
        COALESCE(
            CASE
                WHEN t.created_by = ta_sub.user_id
                     AND (t.assigned_to LIKE '%,%' OR (SELECT COUNT(*) FROM task_assignees ta_cnt WHERE ta_cnt.task_id = t.id) > 1)
                THEN NULL
                ELSE COALESCE(
                    (SELECT name FROM statuses WHERE id = ta_sub.status_id LIMIT 1),
                    (SELECT name FROM statuses WHERE id = ta_sub.status LIMIT 1),
                    (SELECT name FROM statuses WHERE normalized_name = LOWER(CAST(ta_sub.status AS CHAR)) COLLATE utf8mb4_unicode_ci LIMIT 1)
                )
            END,
            (SELECT name FROM statuses WHERE id = t.status_id LIMIT 1),
            (SELECT name FROM statuses WHERE id = t.status LIMIT 1),
            (SELECT name FROM statuses WHERE normalized_name = LOWER(CAST(t.status AS CHAR)) COLLATE utf8mb4_unicode_ci LIMIT 1),
            CAST(t.status AS CHAR) COLLATE utf8mb4_unicode_ci, 'Pending'
        ) AS status,
        COALESCE(
            CASE
                WHEN t.created_by = ta_sub.user_id
                     AND (t.assigned_to LIKE '%,%' OR (SELECT COUNT(*) FROM task_assignees ta_cnt WHERE ta_cnt.task_id = t.id) > 1)
                THEN NULL
                ELSE COALESCE(
                    (SELECT name FROM statuses WHERE id = ta_sub.status_id LIMIT 1),
                    (SELECT name FROM statuses WHERE id = ta_sub.status LIMIT 1),
                    (SELECT name FROM statuses WHERE normalized_name = LOWER(CAST(ta_sub.status AS CHAR)) COLLATE utf8mb4_unicode_ci LIMIT 1)
                )
            END,
            (SELECT name FROM statuses WHERE id = t.status_id LIMIT 1),
            (SELECT name FROM statuses WHERE id = t.status LIMIT 1),
            CAST(t.status AS CHAR) COLLATE utf8mb4_unicode_ci, 'Pending'
        ) AS user_status,
        COALESCE(ta_sub.completed_at, t.completed_at) AS completed_at,
        COALESCE(
            (SELECT GROUP_CONCAT(u.name ORDER BY u.name SEPARATOR ', ') FROM task_assignees ta2 JOIN users u ON u.id=ta2.user_id WHERE ta2.task_id=t.id),
            (SELECT GROUP_CONCAT(u.name ORDER BY u.id SEPARATOR ', ') FROM users u WHERE FIND_IN_SET(u.id, t.assigned_to) > 0),
            a.name
        ) AS assigned_name,
        c.name creator_name, p.name project_name, COALESCE(t.project_id, p.id) AS project_id, p.manager_id, v.name verifier_name, blocker.name AS blocked_by_name,
        CASE WHEN t.due_date IS NOT NULL AND t.due_date >= CURDATE() AND TIMESTAMPDIFF(HOUR, NOW(), CONCAT(t.due_date, ' 23:59:59')) <= 24 AND COALESCE(
            (SELECT name FROM statuses WHERE id = ta_sub.status_id LIMIT 1),
            (SELECT name FROM statuses WHERE id = ta_sub.status LIMIT 1),
            (SELECT name FROM statuses WHERE id = t.status_id LIMIT 1),
            (SELECT name FROM statuses WHERE id = t.status LIMIT 1),
            CAST(t.status AS CHAR) COLLATE utf8mb4_unicode_ci, '' COLLATE utf8mb4_unicode_ci
        ) NOT IN ('Completed' COLLATE utf8mb4_unicode_ci,'Cancelled' COLLATE utf8mb4_unicode_ci) THEN 1 ELSE 0 END AS is_due_soon_24h,
        CASE WHEN t.due_date<CURDATE() AND (COALESCE(t.is_routine, 0) = 0 OR COALESCE(t.routine_status, '') <> 'active') AND COALESCE(
            (SELECT name FROM statuses WHERE id = ta_sub.status_id LIMIT 1),
            (SELECT name FROM statuses WHERE id = ta_sub.status LIMIT 1),
            (SELECT name FROM statuses WHERE id = t.status_id LIMIT 1),
            (SELECT name FROM statuses WHERE id = t.status LIMIT 1),
            CAST(t.status AS CHAR) COLLATE utf8mb4_unicode_ci, '' COLLATE utf8mb4_unicode_ci
        ) NOT IN ('Completed' COLLATE utf8mb4_unicode_ci,'Cancelled' COLLATE utf8mb4_unicode_ci) THEN 1 ELSE 0 END is_overdue
    FROM tasks t
    LEFT JOIN task_assignees ta_sub ON ta_sub.task_id=t.id AND ta_sub.user_id=?
    LEFT JOIN users a ON a.id=t.assigned_to
    LEFT JOIN users c ON c.id=t.created_by
    LEFT JOIN projects p ON p.id=t.project_id
    LEFT JOIN users v ON v.id=t.verified_by
    LEFT JOIN users blocker ON blocker.id=t.blocked_by
`;


const canView = async (u, t) => {
    if (u.role === 'admin') return true;
    if (String(t.created_by) === String(u.id)) return true;
    const assignedArr = String(t.assigned_to || '').split(',').map(x => x.trim());
    if (assignedArr.includes(String(u.id))) return true;
    const isAssignee = await db.prepare('SELECT 1 FROM task_assignees WHERE task_id=? AND user_id=?').get(t.id, u.id);
    if (isAssignee) return true;
    const forwardLog = await db.prepare('SELECT 1 FROM task_forward_logs WHERE task_id=? AND (from_user_id=? OR to_user_id=?)').get(t.id, u.id, u.id);
    if (forwardLog) return true;
    return false;
};

const statusRank = (statusStr) => {
    const s = String(statusStr || '').toLowerCase().trim();
    if (s === 'planned' || s === '4') return 1;
    if (s === 'pending' || s === '0') return 2;
    if (s === 'in progress' || s === '1') return 3;
    if (s === 'completed' || s === '2') return 4;
    if (s === 'cancelled' || s === '3') return 5;
    return 6;
};

const priorityRank = (priorityStr) => {
    const p = String(priorityStr || '').toLowerCase().trim();
    if (p === 'critical') return 1;
    if (p === 'high') return 2;
    if (p === 'medium') return 3;
    if (p === 'low') return 4;
    return 5;
};

const getTasksWithPaginationAndCounts = async (req) => {
    const u = req.session.user;
    const orgId = u.organization_id || 1;

    let baseFilter = 't.organization_id=?';
    let baseParams = [orgId];

    if (u.role === 'employee' || u.role === 'manager') {
        baseFilter += ' AND (t.created_by=? OR FIND_IN_SET(?, t.assigned_to) > 0 OR t.id IN (SELECT task_id FROM task_assignees WHERE user_id=?) OR t.id IN (SELECT task_id FROM task_forward_logs WHERE from_user_id=? OR to_user_id=?))';
        baseParams.push(u.id, u.id, u.id, u.id, u.id);
    }

    const taskStatusSql = `COALESCE(
        CASE
            WHEN t.created_by = ta_sub.user_id
                 AND (t.assigned_to LIKE '%,%' OR (SELECT COUNT(*) FROM task_assignees ta_cnt WHERE ta_cnt.task_id = t.id) > 1)
            THEN NULL
            ELSE COALESCE(
                (SELECT name FROM statuses WHERE id = ta_sub.status_id LIMIT 1),
                (SELECT name FROM statuses WHERE id = ta_sub.status LIMIT 1),
                (SELECT name FROM statuses WHERE normalized_name = LOWER(CAST(ta_sub.status AS CHAR)) COLLATE utf8mb4_unicode_ci LIMIT 1)
            )
        END,
        (SELECT name FROM statuses WHERE id = t.status_id LIMIT 1),
        (SELECT name FROM statuses WHERE id = t.status LIMIT 1),
        (SELECT name FROM statuses WHERE normalized_name = LOWER(CAST(t.status AS CHAR)) COLLATE utf8mb4_unicode_ci LIMIT 1),
        CAST(t.status AS CHAR) COLLATE utf8mb4_unicode_ci, 'Pending'
    )`;

    // 1. Calculate overall top KPI counts directly from database
    const kpiCountSql = `
        SELECT 
            COUNT(DISTINCT t.id) AS total,
            COUNT(DISTINCT CASE WHEN LOWER(${taskStatusSql}) IN ('completed', '2') THEN t.id END) AS completed,
            COUNT(DISTINCT CASE WHEN LOWER(${taskStatusSql}) IN ('pending', 'planned', '0', '4') THEN t.id END) AS pending,
            COUNT(DISTINCT CASE WHEN LOWER(${taskStatusSql}) IN ('in progress', '1') THEN t.id END) AS progress,
            COUNT(DISTINCT CASE WHEN t.due_date < CURDATE() AND (COALESCE(t.is_routine, 0) = 0 OR COALESCE(t.routine_status, '') <> 'active') AND LOWER(${taskStatusSql}) NOT IN ('completed', 'cancelled', '2', '3') THEN t.id END) AS overdueCount,
            COUNT(DISTINCT CASE WHEN t.is_blocked = 1 AND LOWER(${taskStatusSql}) NOT IN ('completed', 'cancelled', '2', '3') THEN t.id END) AS blockedCount
        FROM tasks t
        LEFT JOIN task_assignees ta_sub ON ta_sub.task_id = t.id AND ta_sub.user_id = ?
        WHERE ${baseFilter}
          AND NOT (t.is_routine = 1 AND t.routine_status = 'active' AND t.routine_active_date IS NULL)
    `;
    const kpiRow = (await db.prepare(kpiCountSql).get(u.id, ...baseParams)) || {};
    const kpiCounts = {
        total: Number(kpiRow.total || 0),
        completed: Number(kpiRow.completed || 0),
        pending: Number(kpiRow.pending || 0),
        progress: Number(kpiRow.progress || 0),
        overdueCount: Number(kpiRow.overdueCount || 0),
        blockedCount: Number(kpiRow.blockedCount || 0)
    };

    // 2. Build task list filters
    const tab = (req.query.task_tab && req.query.task_tab.trim() !== '') ? req.query.task_tab.trim().toLowerCase() : 'assigned-to-me';
    // In Assigned tab, creators track overall task status (tasks.status) rather than personal sub-status
    const statusLookupUserId = tab === 'assigned-by-me' ? 0 : u.id;
    const filters = [baseFilter];
    const queryParams = [statusLookupUserId, ...baseParams];

    if (req.query.forwarded === '1') {
        filters.push('t.is_forwarded=1');
    }
    if (req.query.blocked === '1') {
        filters.push(`t.is_blocked=1 AND LOWER(${taskStatusSql}) NOT IN ('completed', 'cancelled', '2', '3')`);
    }

    // Filter by KPI status (default to 'pending' if not specified)
    const statusVal = req.query.status !== undefined ? req.query.status.trim().toLowerCase() : 'pending';
    if (tab !== 'assigned-by-me' || statusVal !== 'all') {
        filters.push("NOT (t.is_routine = 1 AND t.routine_status = 'active' AND t.routine_active_date IS NULL)");
    }
    if (statusVal) {
        if (statusVal === 'pending') {
            filters.push(`LOWER(${taskStatusSql}) IN ('pending', 'planned', '0', '4')`);
        } else if (statusVal === 'in progress' || statusVal === 'in-progress') {
            filters.push(`LOWER(${taskStatusSql}) IN ('in progress', '1')`);
        } else if (statusVal === 'completed') {
            filters.push(`LOWER(${taskStatusSql}) IN ('completed', '2')`);
        } else if (statusVal === 'overdue') {
            filters.push(`(t.due_date < CURDATE() AND (COALESCE(t.is_routine, 0) = 0 OR COALESCE(t.routine_status, '') <> 'active') AND LOWER(${taskStatusSql}) NOT IN ('completed', 'cancelled', '2', '3'))`);
        } else if (statusVal === 'closed' || statusVal === 'cancelled') {
            filters.push(`LOWER(${taskStatusSql}) IN ('cancelled', 'closed', '3')`);
        } else if (statusVal !== 'all' && statusVal !== '') {
            filters.push(`LOWER(${taskStatusSql}) = ?`);
            queryParams.push(statusVal);
        }
    }

    if (req.query.priority) {
        filters.push("LOWER(t.priority) = ?");
        queryParams.push(req.query.priority.trim().toLowerCase());
    }

    if (req.query.employee) {
        filters.push("FIND_IN_SET(?, t.assigned_to) > 0");
        queryParams.push(req.query.employee.trim().toLowerCase());
    }

    if (req.query.project && req.query.project.toLowerCase() !== 'all projects' && req.query.project.toLowerCase() !== 'all') {
        filters.push("(LOWER(p.name) = ? OR CAST(t.project_id AS CHAR) = ?)");
        const projVal = req.query.project.trim().toLowerCase();
        queryParams.push(projVal, projVal);
    }

    if (tab === 'assigned-to-me') {
        filters.push("(FIND_IN_SET(?, t.assigned_to) > 0 OR t.id IN (SELECT task_id FROM task_assignees WHERE user_id=?))");
        queryParams.push(u.id, u.id);
    } else if (tab === 'assigned-by-me') {
        filters.push("(t.created_by = ? AND (NOT FIND_IN_SET(?, t.assigned_to) > 0 OR (LENGTH(t.assigned_to) - LENGTH(REPLACE(t.assigned_to, ',', '')) + 1) > 1))");
        queryParams.push(u.id, u.id);
    }

    if (req.query.q) {
        filters.push(`(
            t.title LIKE ? 
            OR t.description LIKE ? 
            OR CAST(t.id AS CHAR) LIKE ? 
            OR CAST(t.task_number AS CHAR) LIKE ? 
            OR p.name LIKE ? 
            OR c.name LIKE ? 
            OR a.name LIKE ? 
            OR t.id IN (SELECT ta3.task_id FROM task_assignees ta3 JOIN users u3 ON u3.id=ta3.user_id WHERE u3.name LIKE ?)
        )`);
        const qVal = `%${req.query.q.trim()}%`;
        queryParams.push(qVal, qVal, qVal, qVal, qVal, qVal, qVal, qVal);
    }

    // Filtered Total Count for Pagination
    const totalFilteredRow = (await db.prepare(`
        SELECT COUNT(DISTINCT t.id) AS count
        FROM tasks t
        LEFT JOIN task_assignees ta_sub ON ta_sub.task_id = t.id AND ta_sub.user_id = ?
        LEFT JOIN projects p ON p.id = t.project_id
        LEFT JOIN users c ON c.id = t.created_by
        LEFT JOIN users a ON a.id = t.assigned_to
        WHERE ` + filters.join(' AND ')
    ).get(...queryParams)) || {};

    const totalFiltered = Number(totalFilteredRow.count || 0);

    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.max(1, parseInt(req.query.limit) || 20);
    const offset = (page - 1) * limit;

    const orderSql = ` ORDER BY 
        CASE LOWER(${taskStatusSql})
            WHEN 'planned' THEN 1 WHEN '4' THEN 1
            WHEN 'pending' THEN 2 WHEN '0' THEN 2
            WHEN 'in progress' THEN 3 WHEN '1' THEN 3
            WHEN 'completed' THEN 4 WHEN '2' THEN 4
            WHEN 'cancelled' THEN 5 WHEN '3' THEN 5
            ELSE 6
        END ASC,
        CASE 
            WHEN LOWER(${taskStatusSql}) IN ('completed', '2') THEN 0
            ELSE CASE LOWER(COALESCE(
                (SELECT name FROM priorities WHERE id = t.priority_id LIMIT 1),
                t.priority, 'medium'
            ))
                WHEN 'critical' THEN 1 WHEN '3' THEN 1
                WHEN 'high' THEN 2 WHEN '2' THEN 2
                WHEN 'medium' THEN 3 WHEN '1' THEN 3
                WHEN 'low' THEN 4 WHEN '0' THEN 4
                ELSE 5
            END
        END ASC,
        CASE 
            WHEN LOWER(${taskStatusSql}) IN ('completed', '2') THEN COALESCE(ta_sub.completed_at, t.completed_at, t.created_at)
            ELSE t.created_at
        END DESC LIMIT ${limit} OFFSET ${offset}`;

    const sql = baseQuery + " WHERE " + filters.join(' AND ') + orderSql;
    const rawTasks = await db.prepare(sql).all(...queryParams);
    const tasks = rawTasks.map(t => ({
        ...t,
        status: formatTaskStatusLabel(t.status),
        user_status: formatTaskStatusLabel(t.user_status)
    }));

    const hasMore = (page * limit) < totalFiltered;

    return {
        tasks,
        kpiCounts,
        pagination: {
            page,
            limit,
            totalFiltered,
            hasMore
        }
    };
};

exports.listApi = async (req, res) => {
    try {
        const data = await getTasksWithPaginationAndCounts(req);
        res.json({
            success: true,
            tasks: data.tasks,
            kpiCounts: data.kpiCounts,
            pagination: data.pagination
        });
    } catch (err) {
        console.error('listApi error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
};

exports.list = async (req, res, next) => {
    try {
        const u = req.session.user;
        const orgId = u.organization_id || 1;

        try { await routineService.syncDailyRoutines(); } catch (syncErr) { console.error('syncDailyRoutines error:', syncErr.message); }

        const { tasks, kpiCounts, pagination } = await getTasksWithPaginationAndCounts(req);

        const rawEmployees = await db.prepare("SELECT u.id, u.name, u.email, COALESCE(NULLIF(d.name, ''), u.department, '') AS department, COALESCE(NULLIF(des.name, ''), u.designation, '') AS designation, u.role FROM users u LEFT JOIN departments d ON d.id = u.department_id LEFT JOIN designations des ON des.id = u.designation_id WHERE u.role='employee' AND u.active=1 AND (u.organization_id=? OR u.id IN (SELECT user_id FROM user_organizations WHERE organization_id=?)) ORDER BY u.name").all(orgId, orgId);
        const rawManagers = await db.prepare("SELECT u.id, u.name, u.email, COALESCE(NULLIF(d.name, ''), u.department, '') AS department, COALESCE(NULLIF(des.name, ''), u.designation, '') AS designation, u.role FROM users u LEFT JOIN departments d ON d.id = u.department_id LEFT JOIN designations des ON des.id = u.designation_id WHERE u.role='manager' AND u.active=1 AND (u.organization_id=? OR u.id IN (SELECT user_id FROM user_organizations WHERE organization_id=?)) ORDER BY u.name").all(orgId, orgId);

        const deptScope = await departmentAccessService.getUserDepartmentScope(orgId, u);
        const employees = departmentAccessService.filterUsersByDeptScope(rawEmployees, deptScope);
        const managers = departmentAccessService.filterUsersByDeptScope(rawManagers, deptScope);

        const reportingUsers = await db.prepare("SELECT id,name,role,designation FROM users WHERE role IN ('manager','admin') AND active=1 AND (organization_id=? OR id IN (SELECT user_id FROM user_organizations WHERE organization_id=?)) ORDER BY role, name").all(orgId, orgId);
        const projects = await fetchOrgSelectableProjects(orgId);

        res.render('tasks', {
            tasks,
            kpiCounts,
            pagination,
            employees,
            managers,
            deptScope,
            reportingUsers,
            projects,
            filters: req.query
        });
    } catch (err) {
        if (typeof next === 'function') next(err);
        else res.status(500).render('error', { message: err.message });
    }
};

exports.detail = async (req, res) => {
    const orgId = req.session.user.organization_id || 1;
    // Pass 0 for ta_sub lookup so task.status reflects true overall task status while taskAssignees holds per-member statuses
    const task = await db.prepare(baseQuery + ' WHERE t.id=? AND t.organization_id=?').get(0, req.params.id, orgId);
    if (!task || !(await canView(req.session.user, task))) {
        return res.redirect('/tasks?error=deleted');
    }
    task.status = formatTaskStatusLabel(task.status);
    task.user_status = formatTaskStatusLabel(task.user_status);
    const rawComments = await db.prepare('SELECT c.*,u.name FROM comments c JOIN users u ON u.id=c.user_id WHERE task_id=? ORDER BY c.created_at').all(task.id);
    const rawAttachments = await db.prepare('SELECT id, task_id, comment_id, original_name, file_type, mime_type, file_size, is_hd, created_at FROM attachments WHERE task_id=? ORDER BY id ASC').all(task.id);
    const attachmentsByComment = new Map();
    for (const att of rawAttachments) {
        if (att.comment_id) {
            const cid = Number(att.comment_id);
            if (!attachmentsByComment.has(cid)) attachmentsByComment.set(cid, []);
            attachmentsByComment.get(cid).push(att);
        }
    }
    const comments = rawComments.map(c => ({
        ...c,
        attachments: attachmentsByComment.get(Number(c.id)) || []
    }));
    const attachments = rawAttachments;
    const rawEmployees = await db.prepare("SELECT u.id, u.name, u.email, COALESCE(NULLIF(d.name, ''), u.department, '') AS department, COALESCE(NULLIF(des.name, ''), u.designation, '') AS designation, u.role FROM users u LEFT JOIN departments d ON d.id = u.department_id LEFT JOIN designations des ON des.id = u.designation_id WHERE u.role='employee' AND u.active=1 AND (u.organization_id=? OR u.id IN (SELECT user_id FROM user_organizations WHERE organization_id=?)) ORDER BY u.name").all(orgId, orgId);
    const rawManagers = await db.prepare("SELECT u.id, u.name, u.email, COALESCE(NULLIF(d.name, ''), u.department, '') AS department, COALESCE(NULLIF(des.name, ''), u.designation, '') AS designation, u.role FROM users u LEFT JOIN departments d ON d.id = u.department_id LEFT JOIN designations des ON des.id = u.designation_id WHERE u.role='manager' AND u.active=1 AND (u.organization_id=? OR u.id IN (SELECT user_id FROM user_organizations WHERE organization_id=?)) ORDER BY u.name").all(orgId, orgId);
    const deptScope = await departmentAccessService.getUserDepartmentScope(orgId, req.session.user);
    const employees = departmentAccessService.filterUsersByDeptScope(rawEmployees, deptScope);
    const managers = departmentAccessService.filterUsersByDeptScope(rawManagers, deptScope);
    const projects = await fetchOrgSelectableProjects(orgId, task.project_id);
    const forwardLogs = await db.prepare(`
        SELECT f.*, ufrom.name as from_name, uto.name as to_name
        FROM task_forward_logs f
        JOIN users ufrom ON ufrom.id = f.from_user_id
        JOIN users uto ON uto.id = f.to_user_id
        WHERE f.task_id = ?
        ORDER BY f.created_at ASC
    `).all(task.id);

    const rawTaskAssignees = await db.prepare(`
        SELECT ta.*,
            u.name, u.role, u.designation,
            COALESCE(
                (SELECT name FROM statuses WHERE id = ta.status_id LIMIT 1),
                (SELECT name FROM statuses WHERE id = ta.status LIMIT 1),
                (SELECT name FROM statuses WHERE normalized_name = LOWER(CAST(ta.status AS CHAR) COLLATE utf8mb4_unicode_ci) LIMIT 1),
                CASE CAST(ta.status AS CHAR) COLLATE utf8mb4_unicode_ci
                    WHEN 'Pending' THEN 'Pending'
                    WHEN 'In Progress' THEN 'In Progress'
                    WHEN 'Completed' THEN 'Completed'
                    WHEN 'Cancelled' THEN 'Closed'
                    ELSE CAST(ta.status AS CHAR) COLLATE utf8mb4_unicode_ci
                END
            ) AS status
        FROM task_assignees ta
        JOIN users u ON u.id=ta.user_id
        WHERE ta.task_id=?
    `).all(task.id);
    const taskAssignees = rawTaskAssignees.map(a => ({ ...a, status: formatTaskStatusLabel(a.status) }));

    const taskReminders = await db.prepare(`
        SELECT r.*, u.name as notify_user_name, creator.name as creator_name
        FROM task_reminders r
        JOIN users u ON u.id = r.notify_user_id
        JOIN users creator ON creator.id = r.user_id
        WHERE r.task_id = ? AND r.is_active = 1
        ORDER BY r.created_at DESC
    `).all(task.id);

    // Auto mark notifications for this task as read when user opens the task
    try {
        await db.prepare(
            'UPDATE notifications SET is_read=1 WHERE user_id=? AND (link=? OR link LIKE ?) AND is_read=0'
        ).run(req.session.user.id, `/tasks/${req.params.id}`, `/tasks/${req.params.id}%`);
    } catch(e) {}

    const chatTimeline = await routineService.buildRoutineChatTimeline({ task, comments });
    let routineMeta = null;
    if (task.is_routine) {
        const startYMD = routineService.toYMD(task.routine_start_date);
        const endYMD = routineService.toYMD(task.routine_end_date);
        const activeYMD = routineService.toYMD(task.routine_active_date);
        let totalDays = 0;
        if (startYMD && endYMD && endYMD >= startYMD) {
            totalDays = Math.round((new Date(`${endYMD}T00:00:00Z`) - new Date(`${startYMD}T00:00:00Z`)) / 86400000) + 1;
        }
        const managerIds = String(task.manager_id || '').split(',').map(x => Number(x.trim()));
        const isCreatorUser = Number(task.created_by) === Number(req.session.user.id);
        const isProjMgrUser = managerIds.includes(Number(req.session.user.id));
        const canManageRoutine = isCreatorUser || (req.session.user.role !== 'admin' && isProjMgrUser);
        routineMeta = {
            startDate: startYMD,
            endDate: endYMD,
            startDateLabel: routineService.formatShortDate(startYMD),
            endDateLabel: routineService.formatShortDate(endYMD),
            dailyTimeInput: routineService.normalizeTimeToHMS(task.routine_daily_time).slice(0, 5),
            dailyTimeLabel: routineService.formatDisplayTime(task.routine_daily_time),
            activeDateLabel: activeYMD ? routineService.formatShortDate(activeYMD) : 'Waiting for schedule time',
            status: task.routine_status || 'active',
            mandatory: Boolean(task.routine_mandatory),
            totalDays,
            canManageRoutine
        };
    }

    res.render('task-detail', {
        task,
        comments,
        chatTimeline,
        routineMeta,
        attachments,
        cloudinaryConfigured: cloudinaryService.isConfigured(),
        employees,
        managers,
        deptScope,
        projects,
        forwardLogs,
        taskAssignees,
        taskReminders,
        success: req.query.success || ''
    });
};

exports.forward = async (req, res) => {
    try {
        const taskId = Number(req.params.id);
        const toUserId = Number(req.body.to_user_id);
        const reason = String(req.body.reason || '').trim();
        const user = req.session.user;

        if (!taskId || !toUserId) {
            return res.status(400).render('error', { message: 'Invalid task or target colleague selected.' });
        }

        const task = await db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId);
        if (!task) return res.status(404).render('error', { message: 'Task not found' });

        if (user.role === 'admin') {
            return res.status(403).render('error', { message: 'Admin can only view tasks. Forwarding is disabled in Updates.' });
        }

        const orgId = user.organization_id || 1;
        const targetUser = await db.prepare(`
            SELECT u.*, COALESCE(NULLIF(d.name, ''), u.department, '') AS dept_name
            FROM users u
            LEFT JOIN departments d ON d.id = u.department_id
            WHERE u.id=? AND u.role IN ('employee', 'manager') AND u.active=1
              AND (u.organization_id=? OR u.id IN (SELECT user_id FROM user_organizations WHERE organization_id=?))
        `).get(toUserId, orgId, orgId);
        if (!targetUser) return res.status(400).render('error', { message: 'Selected colleague not found or inactive in your organization.' });
        const fwdDeptScope = await departmentAccessService.getUserDepartmentScope(orgId, user);
        if (!departmentAccessService.filterUsersByDeptScope([targetUser], fwdDeptScope).length) {
            return res.status(403).render('error', { message: 'Access denied: You can only forward tasks to allowed departments.' });
        }

        const fromUser = await db.prepare("SELECT name FROM users WHERE id=?").get(user.id);
        const noteText = reason || 'Handover';

        await db.prepare('INSERT INTO task_forward_logs(task_id, from_user_id, to_user_id, reason) VALUES(?,?,?,?)')
            .run(taskId, Number(user.id), Number(targetUser.id), noteText);

        const currentAssignees = String(task.assigned_to || '').split(',').map(x => x.trim()).filter(Boolean);
        const isCreatorForwarding = Number(task.created_by) === Number(user.id);
        const isSenderAlreadyAssignee = currentAssignees.includes(String(user.id));

        // Ensure existing assignees (from single-assignee tasks) keep their current sub-status before main task flips to In Progress
        const prevStatusId = Number(task.status_id !== undefined && task.status_id !== null ? task.status_id : 0);
        for (const existingUid of currentAssignees) {
            if (Number(existingUid) && Number(existingUid) !== Number(targetUser.id)) {
                await db.prepare(`
                    INSERT IGNORE INTO task_assignees(task_id, user_id, status, status_id, completed_at)
                    VALUES(?,?,?,?,NULL)
                `).run(taskId, Number(existingUid), prevStatusId, prevStatusId);
            }
        }

        // 1. Target user (receiver) is assigned with Pending status (0)
        await db.prepare(`
            INSERT INTO task_assignees(task_id, user_id, status, status_id, completed_at)
            VALUES(?,?,0,0,NULL)
            ON DUPLICATE KEY UPDATE status=0, status_id=0, completed_at=NULL
        `).run(taskId, Number(targetUser.id));

        // 2. If a non-creator assignee (or self-assignee handing off work) forwarded the task,
        // mark sender's individual status as Completed (2); if creator is assigning/delegating to someone else, keep creator as creator only
        if (!isCreatorForwarding || isSenderAlreadyAssignee) {
            await db.prepare(`
                INSERT INTO task_assignees(task_id, user_id, status, status_id, completed_at)
                VALUES(?,?,2,2,NOW())
                ON DUPLICATE KEY UPDATE status=2, status_id=2, completed_at=COALESCE(completed_at, NOW())
            `).run(taskId, Number(user.id));
        }

        if (!currentAssignees.includes(String(targetUser.id))) {
            currentAssignees.push(String(targetUser.id));
        }
        if ((!isCreatorForwarding || isSenderAlreadyAssignee) && !currentAssignees.includes(String(user.id))) {
            currentAssignees.push(String(user.id));
        }
        const updatedAssignedToStr = currentAssignees.join(',');

        // 3. Overall task status becomes In Progress (1) until all assignees complete:
        // - Creator sees "In Progress" in Assigned tab
        // - Non-creator forwarder sees "Completed" in To Do tab
        // - Existing assignees preserve their sub-status (e.g. "Pending") and Receiver sees "Pending" with Forwarded badge in To Do tab
        await db.prepare(`
            UPDATE tasks 
            SET assigned_to=?, 
                is_forwarded=1, 
                status='In Progress', 
                status_id=1, 
                completed_at=NULL, 
                is_verified=0, 
                verified_by=NULL, 
                verified_at=NULL, 
                updated_by=? 
            WHERE id=?
        `).run(updatedAssignedToStr, Number(user.id), taskId);

        await routineService.syncAssigneesOnForward({
            task,
            fromUserId: Number(user.id),
            toUserId: Number(targetUser.id),
            markSenderCompleted: (!isCreatorForwarding || isSenderAlreadyAssignee)
        });

        await activity.log(user.id, 'Task Forwarded', `${fromUser?.name || 'User'} -> ${targetUser.name}: ${task.title}`);

        await notifications.notify(
            targetUser.id,
            `Task Forwarded: ${fromUser?.name || 'User'} has forwarded '${task.title}' to you with note: '${noteText}'`,
            `/tasks/${taskId}`
        );

        res.redirect(`/tasks/${taskId}?success=forwarded`);
    } catch (err) {
        console.error('Task forward error:', err);
        res.status(500).render('error', { message: 'Failed to forward task: ' + err.message });
    }
};

async function fetchOrgSelectableProjects(orgId, includeProjectId = null) {
    const pid = Number(includeProjectId) || 0;
    return db.prepare(`
        SELECT id, name FROM projects
        WHERE organization_id=?
          AND (
              (status NOT IN (2, 3, '2', '3', 'Completed', 'Cancelled') AND status_id NOT IN (2, 3))
              OR name='Self Task'
              OR id=?
          )
        ORDER BY CASE WHEN name='Self Task' THEN 0 ELSE 1 END, name
    `).all(orgId, pid);
}

function sanitizeEstimatedHours(rawVal, maxHours = 999) {
    const n = Number(rawVal);
    if (!Number.isFinite(n) || n <= 0) return 0;
    const clamped = Math.min(maxHours, n);
    return Math.round(clamped * 100) / 100;
}

exports.save = async (req, res) => {
  try {
    const {
        id,
        title,
        description = '',
        priority = 'Medium',
        due_date,
        assigned_to,
        report_to,
        estimated_hours = 0,
        project_id
    } = req.body;

    const orgId = req.session.user.organization_id || 1;
    let pid = project_id ? Number(project_id) : null;
    if (!pid) {
        const selfTaskProj = await db.prepare("SELECT id FROM projects WHERE name='Self Task' AND organization_id=? LIMIT 1").get(orgId);
        if (selfTaskProj) pid = selfTaskProj.id;
    }

    if (id) {
        let rawAssignees = [];
        if (Array.isArray(assigned_to)) rawAssignees = assigned_to;
        else if (assigned_to) rawAssignees = String(assigned_to).split(',');
        else rawAssignees = [req.session.user.id];

        const assignees = [...new Set(rawAssignees.map(x => Number(x)).filter(Boolean))];
        const assignedToStr = assignees.join(',');

        if (req.session.user.role === 'admin') {
            return res.status(403).render('error', { message: 'Admin can only view tasks. Task editing is disabled in Updates.' });
        }

        const existingTask = await db.prepare('SELECT t.*, p.manager_id FROM tasks t LEFT JOIN projects p ON p.id=t.project_id WHERE t.id=?').get(id);
        if (!existingTask) return res.status(404).render('error', { message: 'Task not found' });

        const isAssigneeInList = String(existingTask.assigned_to || '').split(',').map(x => x.trim()).includes(String(req.session.user.id));
        const isAssigneeInTable = await db.prepare('SELECT 1 FROM task_assignees WHERE task_id=? AND user_id=?').get(id, req.session.user.id);
        const canEdit = Number(req.session.user.id) === Number(existingTask.created_by) ||
                       isAssigneeInList || !!isAssigneeInTable;

        if (!canEdit) {
            return res.status(403).render('error', { message: 'Only the task creator, manager, or assigned user can edit this task.' });
        }

        const isSelfTask = assignees.length === 1 && Number(assignees[0]) === Number(req.session.user.id) ? 1 : 0;

        let updPriorityId = 1;
        let updPriorityName = 'Medium';
        try {
            const pVal = String(priority || '').toLowerCase().trim();
            const pRow = await db.prepare('SELECT id, name FROM priorities WHERE normalized_name=? OR id=?').get(pVal, Number(pVal) || -1);
            if (pRow && pRow.id !== undefined) {
                updPriorityId = Number(pRow.id);
                updPriorityName = pRow.name || priority;
            } else {
                updPriorityName = priority; // keep original text if not found in master
            }
        } catch(e) { updPriorityName = priority; }

        const existingDueStr = existingTask.due_date ? new Date(existingTask.due_date).toISOString().slice(0, 10) : '';
        const effectiveDueDate = due_date || (existingTask.is_routine ? routineService.toYMD(existingTask.due_date) : null);
        const newDueStr = effectiveDueDate ? String(effectiveDueDate).slice(0, 10) : '';
        const dueChanged = existingDueStr !== newDueStr;

        const cleanEstHours = sanitizeEstimatedHours(estimated_hours, existingTask.is_routine ? 24 : 999);
        await db.prepare('UPDATE tasks SET project_id=?,title=?,description=?,priority=?,priority_id=?,due_date=?,assigned_to=?,estimated_hours=?,is_self_task=?,nudge_24h_sent=CASE WHEN ?=1 THEN 0 ELSE nudge_24h_sent END,escalation_4h_sent=CASE WHEN ?=1 THEN 0 ELSE escalation_4h_sent END,updated_by=? WHERE id=?').run(
            pid, title, description, updPriorityName, updPriorityId, effectiveDueDate || null, assignedToStr, cleanEstHours, isSelfTask, dueChanged ? 1 : 0, dueChanged ? 1 : 0, Number(req.session.user.id), id
        );

        for (const targetAssignee of assignees) {
            await db.prepare('INSERT IGNORE INTO task_assignees(task_id, user_id) VALUES(?,?)').run(id, targetAssignee);
            await activity.log(req.session.user.id, 'Task Updated', title);
            await notifications.notify(targetAssignee, `Task Updated: ${req.session.user.name} updated task details for '${title}'`, `/tasks/${id}`);
        }
        if (existingTask.is_routine) {
            await routineService.syncAssigneesOnEdit({
                task: existingTask,
                assignees,
                startDate: req.body.routine_start_date,
                endDate: req.body.routine_end_date,
                dailyTime: req.body.routine_daily_time,
                mandatory: req.body.routine_mandatory !== undefined ? req.body.routine_mandatory : existingTask.routine_mandatory
            });
        }
        res.redirect(`/tasks/${id}`);
    } else {
        let rawAssignees = [];
        if (Array.isArray(assigned_to)) {
            rawAssignees = assigned_to;
        } else if (assigned_to) {
            rawAssignees = [assigned_to];
        } else if (req.session.user.role === 'employee') {
            rawAssignees = [req.session.user.id];
        }

        const assignees = [...new Set(rawAssignees.map(x => Number(x)).filter(Boolean))];
        if (!assignees.length) {
            assignees.push(req.session.user.id);
        }

        if (!title) return res.status(400).render('error', { message: 'Task title is required' });

        let createdBy = req.session.user.id;
        if (report_to && Number(report_to)) {
            createdBy = Number(report_to);
        }

        // assigned_to column in tasks table stores all assigned IDs as comma-separated string: "6,7"
        const assignedToStr = assignees.join(',');
        const isSelfTask = assignees.length === 1 && Number(assignees[0]) === Number(req.session.user.id) ? 1 : 0;
        
        let priorityId = 1; // Default Medium (1)
        let priorityName = 'Medium';
        try {
            const pVal = String(priority || '').toLowerCase().trim();
            const priorityRow = await db.prepare('SELECT id, name FROM priorities WHERE normalized_name=? OR id=?').get(pVal, Number(pVal) || -1);
            if (priorityRow && priorityRow.id !== undefined) {
                priorityId = Number(priorityRow.id);
                priorityName = priorityRow.name || priority;
            } else {
                priorityName = priority;
            }
        } catch(e) { priorityName = priority; }

        let statusId = 0; // Default Pending (0)
        let statusName = 'Pending';
        try {
            const statusRow = await db.prepare("SELECT id, name FROM statuses WHERE normalized_name='pending' OR id=0").get();
            if (statusRow && statusRow.id !== undefined) {
                statusId = Number(statusRow.id);
                statusName = statusRow.name || 'Pending';
            }
        } catch(e) {}

        const orgId = req.session.user.organization_id || 1;
        const taskCreationResult = await createTaskAtomic({
            organization_id: orgId,
            project_id: pid,
            title,
            description,
            priority: priorityName,
            priority_id: priorityId,
            status: statusName,
            status_id: statusId,
            due_date: due_date || null,
            created_by: createdBy,
            assigned_to: assignedToStr,
            estimated_hours: sanitizeEstimatedHours(estimated_hours, 999),
            is_self_task: isSelfTask
        });
        const taskId = taskCreationResult.id;

        try {
            if (assignees.length > 1) {
                for (const targetAssignee of assignees) {
                    await db.prepare('INSERT IGNORE INTO task_assignees(task_id, user_id, status, status_id) VALUES(?,?,?,?)').run(taskId, targetAssignee, statusId, statusId);
                    try { await activity.log(req.session.user.id, 'Task Created', title); } catch(e) {}
                    if (Number(targetAssignee) !== Number(req.session.user.id)) {
                        try { await notifications.notify(targetAssignee, `New task assigned: ${title}`, `/tasks/${taskId}`); } catch(e) {}
                    }
                }
            } else {
                const singleAssignee = assignees[0];
                try { await activity.log(req.session.user.id, 'Task Created', title); } catch(e) {}
                if (Number(singleAssignee) !== Number(req.session.user.id)) {
                    try { await notifications.notify(singleAssignee, `New task assigned: ${title}`, `/tasks/${taskId}`); } catch(e) {}
                }
            }
        } catch(e) {
            console.error('Task notification error:', e);
        }

        return res.redirect(`/tasks/${taskId}`);
    }
  } catch(saveErr) {
    console.error('Task save error:', saveErr);
    return res.status(500).render('error', { message: 'Failed to save task: ' + saveErr.message });
  }
};




exports.saveRoutine = async (req, res) => {
    try {
        const u = req.session.user;
        const orgId = u.organization_id || 1;
        const {
            project_id,
            title,
            description = '',
            priority = 'High',
            assigned_to,
            estimated_hours = 0,
            start_date,
            end_date,
            daily_time = '09:00',
            mandatory
        } = req.body;

        let pid = project_id ? Number(project_id) : null;
        if (!pid) {
            const selfTaskProj = await db.prepare("SELECT id FROM projects WHERE name='Self Task' AND organization_id=? LIMIT 1").get(orgId);
            if (selfTaskProj) pid = selfTaskProj.id;
        }

        let rawAssignees = [];
        if (Array.isArray(assigned_to)) rawAssignees = assigned_to;
        else if (assigned_to) rawAssignees = String(assigned_to).split(',');
        else if (u.role === 'employee') rawAssignees = [u.id];
        const assignees = [...new Set(rawAssignees.map(x => Number(x)).filter(Boolean))];
        if (!assignees.length) assignees.push(u.id);

        if (!title || !start_date || !end_date) {
            return res.status(400).render('error', { message: 'Title, start date, and end date are required for a daily routine task.' });
        }
        if (String(end_date).slice(0, 10) < String(start_date).slice(0, 10)) {
            return res.status(400).render('error', { message: 'Timeline End Date must be on or after Start Date.' });
        }

        let priorityId = 2;
        let priorityName = 'High';
        try {
            const pVal = String(priority || 'High').toLowerCase().trim();
            const pRow = await db.prepare('SELECT id, name FROM priorities WHERE normalized_name=? OR id=?').get(pVal, Number(pVal) || -1);
            if (pRow && pRow.id !== undefined) {
                priorityId = Number(pRow.id);
                priorityName = pRow.name || priority;
            } else {
                priorityName = priority;
            }
        } catch (e) { priorityName = priority; }

        const created = await routineService.createRoutineTask({
            body: { title, description, start_date, end_date, daily_time, mandatory: Boolean(mandatory) },
            user: u,
            orgId,
            projectId: pid,
            assignees,
            priorityName,
            priorityId,
            estimatedHours: sanitizeEstimatedHours(estimated_hours, 24)
        });

        return res.redirect(`/tasks/${created.taskId}?success=routine_created`);
    } catch (err) {
        console.error('saveRoutine error:', err);
        return res.status(500).render('error', { message: 'Failed to create daily routine task: ' + err.message });
    }
};

exports.toggleRoutine = async (req, res) => {
    try {
        const u = req.session.user;
        const orgId = u.organization_id || 1;
        const task = await db.prepare(
            'SELECT t.*, p.manager_id FROM tasks t LEFT JOIN projects p ON p.id=t.project_id WHERE t.id=? AND t.organization_id=? AND t.is_routine=1'
        ).get(req.params.id, orgId);
        if (!task) return res.status(404).render('error', { message: 'Routine task not found' });

        const managerIds = String(task.manager_id || '').split(',').map(x => Number(x.trim()));
        const canManage = Number(task.created_by) === Number(u.id) || (u.role !== 'admin' && managerIds.includes(Number(u.id)));
        if (!canManage) return res.status(403).render('error', { message: 'Only the task assigner or project manager can pause/resume this routine.' });

        const nextStatus = await routineService.togglePauseRoutine(task, u);
        return res.redirect(`/tasks/${task.id}?success=routine_${nextStatus}`);
    } catch (err) {
        console.error('toggleRoutine error:', err);
        return res.status(400).render('error', { message: err.message });
    }
};

exports.stopRoutine = async (req, res) => {
    try {
        const u = req.session.user;
        const orgId = u.organization_id || 1;
        const task = await db.prepare(
            'SELECT t.*, p.manager_id FROM tasks t LEFT JOIN projects p ON p.id=t.project_id WHERE t.id=? AND t.organization_id=? AND t.is_routine=1'
        ).get(req.params.id, orgId);
        if (!task) return res.status(404).render('error', { message: 'Routine task not found' });

        const managerIds = String(task.manager_id || '').split(',').map(x => Number(x.trim()));
        const canManage = Number(task.created_by) === Number(u.id) || (u.role !== 'admin' && managerIds.includes(Number(u.id)));
        if (!canManage) return res.status(403).render('error', { message: 'Only the task assigner or project manager can stop this routine.' });

        await routineService.stopCancelRoutine(task, u);
        return res.redirect(`/tasks/${task.id}?success=routine_stopped`);
    } catch (err) {
        console.error('stopRoutine error:', err);
        return res.status(500).render('error', { message: 'Failed to stop routine: ' + err.message });
    }
};

exports.status = async (req, res) => {
    try {
        const task = await db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
        if (!task || !(await canView(req.session.user, task))) return res.status(403).render('error', {
            message: 'Only assigned users or admin can update this task status'
        });
        if (!['Pending', 'In Progress', 'Completed', 'Cancelled', 'Closed'].includes(req.body.status)) return res.status(400).render('error', {
            message: 'Invalid status'
        });

        const newStatusStr = req.body.status === 'Closed' ? 'Cancelled' : req.body.status;
        const myStatusRow = await db.prepare('SELECT id, name FROM statuses WHERE normalized_name=?').get(String(newStatusStr).toLowerCase());
        const myStatusId = (myStatusRow && myStatusRow.id !== undefined) ? Number(myStatusRow.id) : (newStatusStr.toLowerCase() === 'cancelled' ? 3 : 0);
        const myStatusName = formatTaskStatusLabel(myStatusRow ? myStatusRow.name : newStatusStr);

        // Update specific assignee status in junction table
        await db.prepare('INSERT INTO task_assignees(task_id, user_id, status, status_id, completed_at) VALUES(?,?,?,?,CASE WHEN ?=2 THEN NOW() ELSE NULL END) ON DUPLICATE KEY UPDATE status=?, status_id=?, completed_at=CASE WHEN ?=2 THEN NOW() ELSE NULL END')
            .run(task.id, req.session.user.id, myStatusId, myStatusId, myStatusId, myStatusId, myStatusId, myStatusId);

        // Calculate overall task completion status for multi-assignees or single assignee
        const assignedUserIds = String(task.assigned_to || '').split(',').map(x => Number(x.trim())).filter(Boolean);
        let overallStatusId = myStatusId;

        if (assignedUserIds.length > 1) {
            for (const uid of assignedUserIds) {
                await db.prepare('INSERT IGNORE INTO task_assignees(task_id, user_id, status, status_id) VALUES(?,?,0,0)').run(task.id, uid);
            }
            const stats = await db.prepare("SELECT COUNT(*) total, SUM(CASE WHEN status=2 OR status_id=2 THEN 1 ELSE 0 END) completed FROM task_assignees WHERE task_id=?").get(task.id);
            const total = Math.max(assignedUserIds.length, stats ? Number(stats.total) : 0);
            const completed = stats ? Number(stats.completed) : 0;
            const isAllCompleted = total > 0 && completed >= total;
            overallStatusId = isAllCompleted ? 2 : 1;
        }

        // Resolve overall status name from id
        const overallStatusRow = await db.prepare('SELECT name FROM statuses WHERE id=? LIMIT 1').get(overallStatusId);
        const overallStatusName = overallStatusRow ? overallStatusRow.name : (overallStatusId === 2 ? 'Completed' : (overallStatusId === 1 ? 'In Progress' : 'Pending'));

        const wasCompleted = task.status === 'Completed' || Number(task.status_id) === 2;
        const isReviewerReopening = wasCompleted && overallStatusId !== 2 && !assignedUserIds.includes(Number(req.session.user.id));

        await db.prepare("UPDATE tasks SET status=?, status_id=?, completed_at=CASE WHEN ?=2 THEN NOW() ELSE NULL END, is_verified=CASE WHEN ?=2 THEN is_verified ELSE 0 END, verified_by=CASE WHEN ?=2 THEN verified_by ELSE NULL END, verified_at=CASE WHEN ?=2 THEN verified_at ELSE NULL END, is_blocked=CASE WHEN ? IN (2,3) THEN 0 ELSE is_blocked END, blocker_reason=CASE WHEN ? IN (2,3) THEN NULL ELSE blocker_reason END, blocked_by=CASE WHEN ? IN (2,3) THEN NULL ELSE blocked_by END, blocked_at=CASE WHEN ? IN (2,3) THEN NULL ELSE blocked_at END, rejection_count=COALESCE(rejection_count,0)+?, updated_by=? WHERE id=?")
            .run(overallStatusName, overallStatusId, overallStatusId, overallStatusId, overallStatusId, overallStatusId, overallStatusId, overallStatusId, overallStatusId, overallStatusId, isReviewerReopening ? 1 : 0, req.session.user.id, task.id);

        if (overallStatusId === 2 || overallStatusId === 3) {
            try { await db.prepare('UPDATE task_reminders SET is_active=0 WHERE task_id=?').run(task.id); } catch(e) {}
        }

        if (task.is_routine) {
            try {
                await routineService.syncAssigneeStatusChange({
                    task,
                    userId: req.session.user.id,
                    newStatusName: myStatusName
                });
            } catch (syncErr) { console.error('Routine status sync error:', syncErr.message); }
        }

        try { await activity.log(req.session.user.id, myStatusName === 'Completed' ? 'Task Completed' : 'Task Updated', task.title); } catch(e) {}
        // Notify creator (only if commenter is not the creator themselves)
        if (Number(task.created_by) !== Number(req.session.user.id)) {
            try { await notifications.notify(task.created_by, `${req.session.user.name} changed status of ${task.title} to ${myStatusName}`, `/tasks/${task.id}`); } catch(e) {}
        }

        if (req.xhr || req.headers['x-requested-with'] === 'XMLHttpRequest' || (req.headers.accept && req.headers.accept.includes('application/json'))) {
            return res.json({
                success: true,
                overallStatus: formatTaskStatusLabel(overallStatusName),
                myStatus: formatTaskStatusLabel(myStatusName)
            });
        }

        res.redirect(`/tasks/${task.id}?success=status`);
    } catch (err) {
        console.error('Task status update error:', err);
        if (req.xhr || req.headers['x-requested-with'] === 'XMLHttpRequest' || (req.headers.accept && req.headers.accept.includes('application/json'))) {
            return res.status(500).json({ success: false, error: err.message });
        }
        res.status(500).render('error', { message: 'Failed to update task status: ' + err.message });
    }
};

exports.verify = async (req, res) => {
    try {
        const u = req.session.user;
        const orgId = u.organization_id || 1;
        const task = await db.prepare(baseQuery + ' WHERE t.id=? AND t.organization_id=?').get(u.id, req.params.id, orgId);

        if (!task) return res.status(404).render('error', { message: 'Task not found' });

        const isCreator = Number(task.created_by) === Number(u.id);
        const assignedUserIds = String(task.assigned_to || '').split(',').map(x => Number(x.trim())).filter(Boolean);
        const isAssignedToMe = assignedUserIds.includes(Number(u.id));
        const isAdmin = u.role === 'admin';
        const managerIds = String(task.manager_id || '').split(',').map(x => Number(x.trim()));
        const isProjectManager = managerIds.includes(Number(u.id));
        const isManagerReviewer = (u.role === 'manager' || isProjectManager) && !isAssignedToMe;
        const canVerify = isAdmin || isCreator || isManagerReviewer;

        if (!canVerify) {
            return res.status(403).render('error', { message: 'Only creator, independent manager, or admin can verify this task. Assignees cannot verify their own task.' });
        }

        const action = req.body.action || 'verify';
        if (action === 'unverify') {
            await db.prepare('UPDATE tasks SET is_verified=0, verified_by=NULL, verified_at=NULL, rejection_count=COALESCE(rejection_count,0)+1, updated_by=? WHERE id=?')
                .run(u.id, task.id);
            try { await activity.log(u.id, 'Task Unverified', task.title); } catch(e) {}
        } else {
            await db.prepare('UPDATE tasks SET is_verified=1, verified_by=?, verified_at=NOW(), updated_by=? WHERE id=?')
                .run(u.id, u.id, task.id);
            try { await activity.log(u.id, 'Task Verified', task.title); } catch(e) {}

            // Notify assignees
            const assignees = String(task.assigned_to || '').split(',').map(x => Number(x.trim())).filter(Boolean);
            for (const uid of assignees) {
                if (uid !== u.id) {
                    try {
                        await notifications.notify(uid, `Task Verified: ${u.name} verified '${task.title}'`, `/tasks/${task.id}`);
                    } catch(e) {}
                }
            }
        }

        if (req.xhr || req.headers['x-requested-with'] === 'XMLHttpRequest' || (req.headers.accept && req.headers.accept.includes('application/json'))) {
            return res.json({
                success: true,
                is_verified: action === 'verify' ? 1 : 0,
                verifier_name: u.name,
                verified_at: new Date().toISOString()
            });
        }

        res.redirect(`/tasks/${task.id}?success=${action === 'verify' ? 'verified' : 'unverified'}`);
    } catch (err) {
        console.error('Task verify error:', err);
        if (req.xhr || req.headers['x-requested-with'] === 'XMLHttpRequest' || (req.headers.accept && req.headers.accept.includes('application/json'))) {
            return res.status(500).json({ success: false, error: err.message });
        }
        res.status(500).render('error', { message: 'Failed to verify task: ' + err.message });
    }
};

const cleanupTempFiles = (files) => {
    for (const f of files || []) {
        if (f && f.path) {
            try { fs.unlinkSync(f.path); } catch (e) {}
        }
    }
};

exports.comment = async (req, res) => {
    const files = Array.isArray(req.files) ? req.files : (req.file ? [req.file] : []);
    const wantsJson = req.xhr || req.headers['x-requested-with'] === 'XMLHttpRequest' || (req.headers.accept && req.headers.accept.includes('application/json'));
    const failComment = (status, errorMsg) => {
        if (wantsJson) return res.status(status).json({ success: false, error: errorMsg });
        return res.status(status).render('error', { message: errorMsg });
    };

    try {
        const task = await db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
        const message = String(req.body.message || '').trim();
        if (!task || !(await canView(req.session.user, task))) {
            return failComment(403, 'Not allowed');
        }
        if (!message && !files.length) {
            return failComment(400, 'Please write a message or attach a file.');
        }

        // Validate all attachments before uploading any
        for (const f of files) {
            cloudinaryService.classifyAndValidateFile(f);
        }

        const isHd = ['1', 'true', 'yes', 'on'].includes(String(req.body.is_hd || '').trim().toLowerCase());
        const orgId = task.organization_id || req.session.user.organization_id || 1;
        const uploadedAssets = [];

        for (const f of files) {
            const uploaded = await cloudinaryService.uploadTaskAttachment(f, {
                orgId,
                taskId: task.id,
                isHd
            });
            uploadedAssets.push({ file: f, uploaded });
        }

        const result = await db.prepare('INSERT INTO comments(task_id,user_id,message) VALUES(?,?,?)')
            .run(task.id, req.session.user.id, message);
        const commentId = result.lastInsertRowid;

        const savedAttachments = [];
        for (const { file, uploaded } of uploadedAssets) {
            const attRes = await db.prepare(`
                INSERT INTO attachments(
                    task_id, comment_id, user_id, original_name, stored_name,
                    file_type, mime_type, file_size, storage_provider,
                    cloudinary_public_id, cloudinary_url, is_hd
                ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
            `).run(
                task.id,
                commentId,
                req.session.user.id,
                file.originalname,
                uploaded.publicId,
                uploaded.fileType,
                uploaded.mimeType,
                uploaded.fileSize,
                'cloudinary',
                uploaded.publicId,
                uploaded.url,
                uploaded.isHd
            );
            savedAttachments.push({
                id: attRes.lastInsertRowid,
                task_id: task.id,
                comment_id: commentId,
                original_name: file.originalname,
                file_type: uploaded.fileType,
                mime_type: uploaded.mimeType,
                file_size: uploaded.fileSize,
                is_hd: uploaded.isHd
            });
        }

        await activity.log(req.session.user.id, 'Comment Added', task.title);

        const commenterId = Number(req.session.user.id);
        const notifyIds = new Set();
        if (Number(task.created_by) !== commenterId) notifyIds.add(Number(task.created_by));
        String(task.assigned_to || '').split(',').map(x => Number(x.trim())).filter(Boolean).forEach(uid => {
            if (uid !== commenterId) notifyIds.add(uid);
        });
        if (notifyIds.size > 0) {
            const notifText = files.length
                ? `New update (${files.length} attachment${files.length > 1 ? 's' : ''}) on: ${task.title}`
                : `New comment on: ${task.title}`;
            await notifications.notify([...notifyIds].join(','), notifText, `/tasks/${task.id}`);
        }

        if (wantsJson) {
            return res.json({
                success: true,
                comment: {
                    id: commentId,
                    user_id: req.session.user.id,
                    name: req.session.user.name,
                    message,
                    attachments: savedAttachments,
                    created_at: new Date()
                }
            });
        }

        res.redirect(`/tasks/${task.id}?success=comment`);
    } catch (err) {
        console.error('Task comment/upload error:', err);
        return failComment(400, err.message || 'Failed to post update.');
    } finally {
        cleanupTempFiles(files);
    }
};


exports.upload = async (req, res) => {
    const files = req.file ? [req.file] : [];
    try {
        const task = await db.prepare('SELECT * FROM tasks WHERE id=?').get(req.params.id);
        if (!task || !(await canView(req.session.user, task)) || !req.file) {
            return res.status(400).render('error', { message: 'Upload failed' });
        }
        const isHd = ['1', 'true', 'yes', 'on'].includes(String(req.body.is_hd || '').trim().toLowerCase());
        const uploaded = await cloudinaryService.uploadTaskAttachment(req.file, {
            orgId: task.organization_id || req.session.user.organization_id || 1,
            taskId: task.id,
            isHd
        });
        await db.prepare(`
            INSERT INTO attachments(
                task_id, user_id, original_name, stored_name,
                file_type, mime_type, file_size, storage_provider,
                cloudinary_public_id, cloudinary_url, is_hd
            ) VALUES(?,?,?,?,?,?,?,?,?,?,?)
        `).run(
            task.id,
            req.session.user.id,
            req.file.originalname,
            uploaded.publicId,
            uploaded.fileType,
            uploaded.mimeType,
            uploaded.fileSize,
            'cloudinary',
            uploaded.publicId,
            uploaded.url,
            uploaded.isHd
        );
        res.redirect(`/tasks/${task.id}?success=comment`);
    } catch (err) {
        console.error('Task upload error:', err);
        return res.status(400).render('error', { message: err.message || 'Upload failed' });
    } finally {
        cleanupTempFiles(files);
    }
};

const EXT_MIME_MAP = {
    '.pdf': 'application/pdf',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.bmp': 'image/bmp',
    '.mp4': 'video/mp4',
    '.mov': 'video/quicktime',
    '.webm': 'video/webm',
    '.m4v': 'video/x-m4v',
    '.mkv': 'video/x-matroska',
    '.avi': 'video/x-msvideo',
    '.doc': 'application/msword',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xls': 'application/vnd.ms-excel',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.ppt': 'application/vnd.ms-powerpoint',
    '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    '.csv': 'text/csv',
    '.txt': 'text/plain',
    '.zip': 'application/zip',
    '.rar': 'application/vnd.rar'
};

exports.download = async (req, res) => {
    const attachment = await db.prepare('SELECT * FROM attachments WHERE id=?').get(req.params.id);
    if (!attachment) return res.status(404).render('error', { message: 'File not found' });
    const task = await db.prepare('SELECT * FROM tasks WHERE id=?').get(attachment.task_id);
    if (!task || !(await canView(req.session.user, task))) return res.status(404).render('error', {
        message: 'File not found'
    });

    if (attachment.storage_provider === 'cloudinary' && (attachment.cloudinary_url || attachment.cloudinary_public_id)) {
        try {
            const fetchHeaders = {};
            if (req.headers.range) fetchHeaders.Range = req.headers.range;

            const primaryUrl = cloudinaryService.getFetchUrl(attachment);
            let upstream = primaryUrl ? await fetch(primaryUrl, { headers: fetchHeaders }) : null;

            if (!upstream || !upstream.ok) {
                const signedUrl = cloudinaryService.getSignedDownloadUrl(attachment);
                if (signedUrl && signedUrl !== primaryUrl) {
                    upstream = await fetch(signedUrl, { headers: fetchHeaders });
                }
            }

            if (!upstream || !upstream.ok) {
                return res.status(502).render('error', { message: 'Unable to load attachment right now.' });
            }

            const ext = path.extname(attachment.original_name || '').toLowerCase();
            const resolvedMime = attachment.mime_type || EXT_MIME_MAP[ext] || upstream.headers.get('content-type') || 'application/octet-stream';
            const safeName = String(attachment.original_name || 'attachment').replace(/["\r\n]/g, '_');
            const isDownload = req.query.download === '1';

            res.status(upstream.status === 206 ? 206 : 200);
            res.setHeader('Content-Type', resolvedMime);
            res.setHeader('Content-Disposition', `${isDownload ? 'attachment' : 'inline'}; filename="${safeName}"`);
            res.setHeader('Cache-Control', 'private, max-age=3600');

            for (const h of ['content-length', 'content-range', 'accept-ranges']) {
                const val = upstream.headers.get(h);
                if (val) res.setHeader(h, val);
            }

            if (upstream.body && typeof Readable.fromWeb === 'function') {
                return Readable.fromWeb(upstream.body).pipe(res);
            }
            const arrayBuf = await upstream.arrayBuffer();
            return res.send(Buffer.from(arrayBuf));
        } catch (e) {
            console.error('Attachment proxy stream error:', e.message);
            return res.status(502).render('error', { message: 'Unable to load attachment right now.' });
        }
    }

    res.download(path.join(config.uploadDir, attachment.stored_name), attachment.original_name);
};

exports.duplicate = async (req, res) => res.status(403).render('error', {
    message: 'Duplicate is disabled'
});

exports.remove = async (req, res) => {
    const taskId = req.params.id;
    const task = await db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId);
    if (!task) return res.status(404).render('error', { message: 'Task not found' });
    
    if (req.session.user.role === 'admin') {
        return res.status(403).render('error', { message: 'Admin can only view tasks. Task deletion is disabled in Updates.' });
    }

    const isTaskCompleted = ['completed', '2'].includes(String(task.status || '').toLowerCase().trim()) || Number(task.status_id) === 2;
    if (isTaskCompleted) {
        return res.status(403).render('error', { message: 'Completed tasks cannot be deleted.' });
    }

    const canDelete = Number(req.session.user.id) === Number(task.created_by);

    if (!canDelete) {
        return res.status(403).render('error', { message: 'Only the task assigner (creator) can delete this task.' });
    }

    // Delete comments, attachments (including Cloudinary assets) & assignees
    const taskAttachments = await db.prepare('SELECT cloudinary_public_id, file_type, storage_provider, stored_name FROM attachments WHERE task_id=?').all(taskId);
    for (const att of taskAttachments) {
        if (att.storage_provider === 'cloudinary' && att.cloudinary_public_id) {
            await cloudinaryService.deleteAsset(att.cloudinary_public_id, att.file_type);
        } else if (att.stored_name) {
            try { fs.unlinkSync(path.join(config.uploadDir, att.stored_name)); } catch (e) {}
        }
    }
    await db.prepare('DELETE FROM task_assignees WHERE task_id=?').run(taskId);
    await db.prepare('DELETE FROM comments WHERE task_id=?').run(taskId);
    await db.prepare('DELETE FROM attachments WHERE task_id=?').run(taskId);
    await db.prepare('DELETE FROM task_time_logs WHERE task_id=?').run(taskId);
    await db.prepare('DELETE FROM tasks WHERE id=?').run(taskId);

    await activity.log(req.session.user.id, 'Task Deleted', task.title);

    const assigneesList = String(task.assigned_to || '').split(',').filter(Boolean);
    for (const uid of assigneesList) {
        await notifications.notify(
            uid,
            `Task Deleted: ${req.session.user.name} has deleted the task "${task.title}".`,
            '/tasks'
        );
    }

    res.redirect('/tasks');
};

// ─── Timer: start / pause / stop ───────────────────────────────────────────
exports.timerAction = async (req, res) => {
    try {
        const taskId = Number(req.params.id);
        const userId = Number(req.session.user.id);
        const action = String(req.body.action || '').toLowerCase().trim(); // start | pause | stop

        if (!['start', 'pause', 'stop'].includes(action)) {
            return res.status(400).json({ success: false, error: 'Invalid action. Use start, pause, or stop.' });
        }

        const task = await db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId);
        if (!task || !(await canView(req.session.user, task))) {
            return res.status(403).json({ success: false, error: 'Access denied or task not found.' });
        }

        // Insert the log row using NOW() for accurate MySQL timestamp
        await db.prepare('INSERT INTO task_time_logs (task_id, user_id, action, logged_at) VALUES (?, ?, ?, NOW())')
            .run(taskId, userId, action);

        // --- Sync task status based on timer action ---
        if (action === 'start') {
            // If task is Pending (status_id=0), move it to In Progress (status_id=1)
            const currentStatusId = Number(task.status_id);
            if (currentStatusId === 0 /* Pending */ || currentStatusId === 4 /* Planned */) {
                await db.prepare("UPDATE tasks SET status='In Progress', status_id=1, started_at=COALESCE(started_at, NOW()), updated_by=? WHERE id=?")
                    .run(userId, taskId);
                // Update assignee row too
                await db.prepare("INSERT INTO task_assignees(task_id, user_id, status, status_id) VALUES(?,?,1,1) ON DUPLICATE KEY UPDATE status=1, status_id=1")
                    .run(taskId, userId);
            }
            if (task.is_routine) {
                try { await routineService.syncAssigneeStatusChange({ task, userId, newStatusName: 'In Progress' }); } catch (e) {}
            }
        }
        // pause and stop do NOT change task status — user controls that manually

        return res.json({
            success: true,
            action
        });
    } catch (err) {
        console.error('Timer action error:', err);
        return res.status(500).json({ success: false, error: err.message });
    }
};

// ─── Timer: get net time summary for this user on this task ────────────────
exports.timerSummary = async (req, res) => {
    try {
        const taskId = Number(req.params.id);
        const userId = Number(req.session.user.id);

        const task = await db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId);
        if (!task || !(await canView(req.session.user, task))) {
            return res.status(403).json({ success: false, error: 'Access denied or task not found.' });
        }

        if (task.is_routine && task.routine_status === 'active' && !task.routine_active_date) {
            return res.json({
                success: true,
                myNetSeconds: 0,
                isRunning: false,
                totalNetSeconds: 0,
                perUserTimes: {},
                perUserRunning: {},
                anyRunning: false,
                lastLog: null,
                logs: []
            });
        }

        const routineResetBoundary = task.is_routine
            ? (task.routine_last_reset_at || (task.routine_active_date ? `${routineService.toYMD(task.routine_active_date)} 00:00:00` : null))
            : null;

        // Fetch logs with UNIX_TIMESTAMP to eliminate timezone drift (scoped to current cycle for routine tasks)
        const logs = routineResetBoundary
            ? await db.prepare(
                'SELECT action, UNIX_TIMESTAMP(logged_at) AS logged_ts, logged_at FROM task_time_logs WHERE task_id=? AND user_id=? AND logged_at >= ? ORDER BY id ASC'
            ).all(taskId, userId, routineResetBoundary)
            : await db.prepare(
                'SELECT action, UNIX_TIMESTAMP(logged_at) AS logged_ts, logged_at FROM task_time_logs WHERE task_id=? AND user_id=? ORDER BY id ASC'
            ).all(taskId, userId);

        let netSeconds = 0;
        let lastStartAt = null;

        for (const log of logs) {
            const t = Number(log.logged_ts) * 1000;
            if (log.action === 'start') {
                lastStartAt = t;
            } else if ((log.action === 'pause' || log.action === 'stop') && lastStartAt !== null) {
                netSeconds += Math.max(0, Math.floor((t - lastStartAt) / 1000));
                lastStartAt = null;
            }
        }

        const isRunning = logs.length > 0 && logs[logs.length - 1].action === 'start';
        if (isRunning && lastStartAt !== null) {
            netSeconds += Math.max(0, Math.floor((Date.now() - lastStartAt) / 1000));
        }

        // Fetch all-user logs with UNIX_TIMESTAMP
        const allLogs = routineResetBoundary
            ? await db.prepare(
                'SELECT user_id, action, UNIX_TIMESTAMP(logged_at) AS logged_ts, logged_at FROM task_time_logs WHERE task_id=? AND logged_at >= ? ORDER BY user_id ASC, id ASC'
            ).all(taskId, routineResetBoundary)
            : await db.prepare(
                'SELECT user_id, action, UNIX_TIMESTAMP(logged_at) AS logged_ts, logged_at FROM task_time_logs WHERE task_id=? ORDER BY user_id ASC, id ASC'
            ).all(taskId);

        const userMap = {};
        for (const log of allLogs) {
            if (!userMap[log.user_id]) userMap[log.user_id] = { logs: [], netSeconds: 0, isRunning: false };
            userMap[log.user_id].logs.push(log);
        }
        for (const uid of Object.keys(userMap)) {
            let ls = null;
            let ns = 0;
            for (const log of userMap[uid].logs) {
                const t = Number(log.logged_ts) * 1000;
                if (log.action === 'start') { ls = t; }
                else if ((log.action === 'pause' || log.action === 'stop') && ls !== null) {
                    ns += Math.max(0, Math.floor((t - ls) / 1000));
                    ls = null;
                }
            }
            const lastLog = userMap[uid].logs[userMap[uid].logs.length - 1];
            if (lastLog && lastLog.action === 'start' && ls !== null) {
                ns += Math.max(0, Math.floor((Date.now() - ls) / 1000));
                userMap[uid].isRunning = true;
            }
            userMap[uid].netSeconds = ns;
        }
        const totalNetSeconds = Object.values(userMap).reduce((a, b) => a + b.netSeconds, 0);
        const perUserTimes = {};
        const perUserRunning = {};
        let anyRunning = false;
        for (const [uid, info] of Object.entries(userMap)) {
            perUserTimes[uid] = info.netSeconds;
            perUserRunning[uid] = info.isRunning;
            if (info.isRunning) anyRunning = true;
        }

        return res.json({
            success: true,
            myNetSeconds: netSeconds,
            isRunning,
            totalNetSeconds,
            perUserTimes,
            perUserRunning,
            anyRunning,
            lastLog: logs.length > 0 ? logs[logs.length - 1] : null,
            logs
        });
    } catch (err) {
        console.error('Timer summary error:', err);
        return res.status(500).json({ success: false, error: err.message });
    }
};

exports.saveReminder = async (req, res) => {
    try {
        const taskId = Number(req.params.id);
        const task = await db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId);
        if (!task || !(await canView(req.session.user, task))) {
            return res.status(403).render('error', { message: 'Access denied or task not found.' });
        }

        const { reminder_type, remind_date, remind_time, custom_message, notify_target } = req.body;
        let days_of_week = req.body.days_of_week || '';
        if (Array.isArray(days_of_week)) {
            days_of_week = days_of_week.join(',');
        }

        const type = ['once', 'daily', 'weekly'].includes(reminder_type) ? reminder_type : 'daily';
        const time = remind_time ? (String(remind_time).length === 5 ? `${remind_time}:00` : String(remind_time).slice(0, 8)) : '10:00:00';
        const date = (type === 'once' && remind_date) ? remind_date : null;

        let notifyUserIds = [];
        if (notify_target === 'self') {
            notifyUserIds = [req.session.user.id];
        } else if (notify_target === 'creator') {
            notifyUserIds = [task.created_by];
        } else if (notify_target === 'both') {
            const assignees = String(task.assigned_to || '').split(',').map(x => Number(x.trim())).filter(Boolean);
            notifyUserIds = Array.from(new Set([task.created_by, ...assignees]));
        } else {
            notifyUserIds = String(task.assigned_to || '').split(',').map(x => Number(x.trim())).filter(Boolean);
            if (notifyUserIds.length === 0) notifyUserIds = [req.session.user.id];
        }

        for (const uid of notifyUserIds) {
            await db.prepare(`
                INSERT INTO task_reminders (task_id, user_id, notify_user_id, reminder_type, remind_date, remind_time, days_of_week, custom_message, is_active)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
            `).run(taskId, req.session.user.id, uid, type, date, time, String(days_of_week), custom_message ? String(custom_message).trim() : '');
        }

        if (req.xhr || (req.headers.accept && req.headers.accept.includes('application/json'))) {
            return res.json({ success: true, message: 'Reminder set successfully' });
        }
        res.redirect(`/tasks/${taskId}?success=reminder_saved`);
    } catch (err) {
        console.error('saveReminder error:', err);
        if (req.xhr || (req.headers.accept && req.headers.accept.includes('application/json'))) {
            return res.status(500).json({ success: false, error: err.message });
        }
        res.status(500).render('error', { message: 'Failed to save reminder: ' + err.message });
    }
};

exports.deleteReminder = async (req, res) => {
    try {
        const taskId = Number(req.params.id);
        const reminderId = Number(req.params.reminderId);
        const task = await db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId);
        if (!task || !(await canView(req.session.user, task))) {
            return res.status(403).render('error', { message: 'Access denied.' });
        }

        await db.prepare('UPDATE task_reminders SET is_active=0 WHERE id=? AND task_id=?').run(reminderId, taskId);

        if (req.xhr || (req.headers.accept && req.headers.accept.includes('application/json'))) {
            return res.json({ success: true, message: 'Reminder deleted successfully' });
        }
        res.redirect(`/tasks/${taskId}?success=reminder_deleted`);
    } catch (err) {
        console.error('deleteReminder error:', err);
        res.status(500).render('error', { message: 'Failed to delete reminder: ' + err.message });
    }
};

exports.toggleBlock = async (req, res) => {
    try {
        const u = req.session.user;
        const orgId = u.organization_id || 1;
        const task = await db.prepare(baseQuery + ' WHERE t.id=? AND t.organization_id=?').get(u.id, req.params.id, orgId);
        if (!task || !(await canView(u, task))) {
            return res.status(403).render('error', { message: 'Access denied.' });
        }

        const isIncomplete = !['completed', 'cancelled', '2', '3'].includes(String(task.status || '').toLowerCase().trim());
        if (!isIncomplete) {
            return res.redirect(`/tasks/${task.id}`);
        }

        const action = String(req.body.action || 'block').toLowerCase().trim();
        const reason = String(req.body.blocker_reason || '').trim().slice(0, 480);

        // Fetch all assignees & supervisors for notifications
        const assigneeRows = await db.prepare('SELECT user_id FROM task_assignees WHERE task_id=?').all(task.id);
        const assigneeIds = [...new Set([
            ...String(task.assigned_to || '').split(',').map(x => Number(x.trim())).filter(Boolean),
            ...assigneeRows.map(r => Number(r.user_id)).filter(Boolean)
        ])];
        const projManagers = String(task.manager_id || '').split(',').map(x => Number(x.trim())).filter(Boolean);
        const adminRows = await db.prepare("SELECT id FROM users WHERE role='admin' AND active=1 AND organization_id=?").all(orgId);
        const orgAdmins = adminRows.map(a => Number(a.id)).filter(Boolean);

        if (action === 'unblock') {
            await db.prepare('UPDATE tasks SET is_blocked=0, blocker_reason=NULL, blocked_by=NULL, blocked_at=NULL, updated_by=? WHERE id=?')
                .run(u.id, task.id);

            await db.prepare('INSERT INTO comments(task_id,user_id,message) VALUES(?,?,?)')
                .run(task.id, u.id, `✅ **Blocker Resolved** by ${u.name}. Work can resume.`);
            try { await activity.log(u.id, 'Task Unblocked', task.title); } catch (e) {}

            const notifyTargets = [...new Set([Number(task.created_by), ...projManagers, ...assigneeIds])]
                .filter(uid => uid && uid !== Number(u.id));
            if (notifyTargets.length > 0) {
                await notifications.notify(notifyTargets.join(','), `✅ Blocker Resolved: ${u.name} unblocked '${task.title}'`, `/tasks/${task.id}`, u.id);
            }

            if (req.xhr || (req.headers.accept && req.headers.accept.includes('application/json'))) {
                return res.json({ success: true, is_blocked: 0 });
            }
            return res.redirect(`/tasks/${task.id}?success=unblocked`);
        }

        // Flagging as Blocked
        const finalReason = reason || 'Blocked / Waiting on dependency or approval';
        await db.prepare('UPDATE tasks SET is_blocked=1, blocker_reason=?, blocked_by=?, blocked_at=NOW(), updated_by=? WHERE id=?')
            .run(finalReason, u.id, u.id, task.id);

        await db.prepare('INSERT INTO comments(task_id,user_id,message) VALUES(?,?,?)')
            .run(task.id, u.id, `🚧 **I am Blocked**: ${finalReason}`);
        try { await activity.log(u.id, 'Task Blocked', `${task.title} — ${finalReason}`); } catch (e) {}

        const supervisorTargets = [...new Set([Number(task.created_by), ...projManagers, ...orgAdmins, ...assigneeIds])]
            .filter(uid => uid && uid !== Number(u.id));
        if (supervisorTargets.length > 0) {
            await notifications.notify(
                supervisorTargets.join(','),
                `🚧 Blocker Alert: ${u.name} marked '${task.title}' as BLOCKED — "${finalReason}"`,
                `/tasks/${task.id}`,
                u.id
            );
        }

        if (req.xhr || (req.headers.accept && req.headers.accept.includes('application/json'))) {
            return res.json({ success: true, is_blocked: 1, blocker_reason: finalReason });
        }
        res.redirect(`/tasks/${task.id}?success=blocked`);
    } catch (err) {
        console.error('toggleBlock error:', err);
        if (req.xhr || (req.headers.accept && req.headers.accept.includes('application/json'))) {
            return res.status(500).json({ success: false, error: err.message });
        }
        res.status(500).render('error', { message: 'Failed to update blocker status: ' + err.message });
    }
};

exports.closeTask = async (req, res) => {
    try {
        const u = req.session.user;
        const orgId = u.organization_id || 1;
        const task = await db.prepare('SELECT * FROM tasks WHERE id=? AND organization_id=?').get(req.params.id, orgId);
        if (!task) {
            return res.status(404).render('error', { message: 'Task not found' });
        }
        if (u.role === 'admin') {
            return res.status(403).render('error', { message: 'Admin can only view tasks. Task closing is disabled in Updates.' });
        }

        const assigneeRows = await db.prepare('SELECT user_id FROM task_assignees WHERE task_id=?').all(task.id);
        const assigneeIds = [...new Set([
            ...String(task.assigned_to || '').split(',').map(x => Number(x.trim())).filter(Boolean),
            ...assigneeRows.map(r => Number(r.user_id)).filter(Boolean)
        ])];
        const isCreator = Number(task.created_by) === Number(u.id);
        const isAssignee = assigneeIds.includes(Number(u.id));
        if (!isCreator && !isAssignee) {
            return res.status(403).render('error', { message: 'Only the task assigner or assigned team members can close this task.' });
        }

        const isAlreadyDoneOrClosed = ['completed', 'cancelled', 'closed', '2', '3'].includes(String(task.status || '').toLowerCase().trim()) || [2, 3].includes(Number(task.status_id));
        if (isAlreadyDoneOrClosed) {
            return res.redirect(`/tasks/${task.id}`);
        }

        const reason = String(req.body.close_reason || '').trim().slice(0, 450);

        await db.prepare(
            "UPDATE tasks SET status='Cancelled', status_id=3, completed_at=NULL, is_blocked=0, blocker_reason=NULL, blocked_by=NULL, blocked_at=NULL, updated_by=? WHERE id=?"
        ).run(u.id, task.id);

        for (const uid of assigneeIds) {
            await db.prepare(
                'INSERT INTO task_assignees(task_id, user_id, status, status_id, completed_at) VALUES(?,?,3,3,NULL) ON DUPLICATE KEY UPDATE status=3, status_id=3, completed_at=NULL'
            ).run(task.id, uid);
        }

        try { await db.prepare('UPDATE task_reminders SET is_active=0 WHERE task_id=?').run(task.id); } catch (e) {}
        if (task.is_routine) {
            try {
                await db.prepare("UPDATE task_routine_details SET status='Cancelled', completed_at=NULL WHERE task_id=? AND status IN ('Pending','In Progress')").run(task.id);
                await routineService.stopCancelRoutine(task, u);
            } catch (e) {}
        }

        const commentText = reason
            ? `🔒 **Task Closed** by ${u.name}: ${reason}`
            : `🔒 **Task Closed** by ${u.name} — No further action required.`;
        await db.prepare('INSERT INTO comments(task_id,user_id,message) VALUES(?,?,?)').run(task.id, u.id, commentText);
        try { await activity.log(u.id, 'Task Closed', reason ? `${task.title} — ${reason}` : task.title); } catch (e) {}

        const notifyTargets = [...new Set([Number(task.created_by), ...assigneeIds])]
            .filter(uid => uid && uid !== Number(u.id));
        if (notifyTargets.length > 0) {
            const notifMsg = reason
                ? `🔒 Task Closed: ${u.name} closed '${task.title}' — "${reason}"`
                : `🔒 Task Closed: ${u.name} closed '${task.title}'`;
            await notifications.notify(notifyTargets.join(','), notifMsg, `/tasks/${task.id}`, u.id);
        }

        if (req.xhr || req.headers['x-requested-with'] === 'XMLHttpRequest' || (req.headers.accept && req.headers.accept.includes('application/json'))) {
            return res.json({ success: true, overallStatus: 'Closed', myStatus: 'Closed' });
        }
        return res.redirect(`/tasks/${task.id}?success=closed`);
    } catch (err) {
        console.error('closeTask error:', err);
        if (req.xhr || req.headers['x-requested-with'] === 'XMLHttpRequest' || (req.headers.accept && req.headers.accept.includes('application/json'))) {
            return res.status(500).json({ success: false, error: err.message });
        }
        return res.status(500).render('error', { message: 'Failed to close task: ' + err.message });
    }
};

exports.scanRadar = async (req, res) => {
    try {
        const u = req.session.user;
        if (!u || !['admin', 'manager'].includes(u.role)) {
            return res.status(403).json({ success: false, error: 'Only Admin or Manager can trigger a manual Radar scan.' });
        }
        const orgId = u.organization_id || 1;
        const simulateHoursLeft = req.body.simulate_hours_left !== undefined && req.body.simulate_hours_left !== ''
            ? Number(req.body.simulate_hours_left)
            : null;
        const taskId = req.body.task_id ? Number(req.body.task_id) : null;
        const ignoreIdleWindow = Boolean(req.body.ignore_idle_window);

        const result = await escalationService.checkSmartEscalations({
            force: true,
            orgId,
            taskId,
            simulateHoursLeft,
            ignoreIdleWindow
        });
        return res.json({ success: true, ...result });
    } catch (err) {
        console.error('scanRadar error:', err);
        return res.status(500).json({ success: false, error: err.message });
    }
};
