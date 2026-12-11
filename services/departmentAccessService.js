const { db } = require('../database/init');

/**
 * Parse stored allowed_departments JSON array or comma-separated string into clean unique names.
 */
function parseAllowedDepartments(rawVal) {
    if (!rawVal) return [];
    let items = [];
    if (Array.isArray(rawVal)) {
        items = rawVal;
    } else if (typeof rawVal === 'string') {
        const trimmed = rawVal.trim();
        if (!trimmed) return [];
        if (trimmed.startsWith('[')) {
            try {
                const parsed = JSON.parse(trimmed);
                if (Array.isArray(parsed)) items = parsed;
            } catch (e) {
                items = trimmed.split(',');
            }
        } else {
            items = trimmed.split(',');
        }
    }

    const seen = new Set();
    const cleaned = [];
    for (const item of items) {
        const val = String(item || '').trim();
        const key = val.toLowerCase();
        if (val && !seen.has(key)) {
            seen.add(key);
            cleaned.push(val);
        }
    }
    return cleaned;
}

/**
 * Resolve department visibility rules for the logged-in user inside an organization.
 * - If org.dept_restricted is 0/false OR user.role === 'admin' => full org visibility.
 * - If user.dept_access_mode === 'all' => full org visibility (Super Admin override).
 * - Otherwise returns allowedSet containing user's own department + any granted extra departments.
 */
async function getUserDepartmentScope(orgId, sessionUser) {
    const activeOrgId = Number(orgId || (sessionUser && sessionUser.organization_id) || 1);
    const role = String((sessionUser && sessionUser.role) || 'employee').trim().toLowerCase();

    if (role === 'admin') {
        return {
            restricted: false,
            mode: 'all',
            userDepartment: '',
            allowedDepartments: [],
            allowedSet: null
        };
    }

    try {
        const orgRow = await db.prepare('SELECT COALESCE(dept_restricted, 0) AS dept_restricted FROM organizations WHERE id = ? LIMIT 1').get(activeOrgId);
        if (!orgRow || !Number(orgRow.dept_restricted)) {
            return {
                restricted: false,
                mode: 'all',
                userDepartment: '',
                allowedDepartments: [],
                allowedSet: null
            };
        }

        const userId = Number(sessionUser && sessionUser.id);
        let userDept = '';
        let accessMode = 'own';
        let extraDepts = [];

        if (userId) {
            const uRow = await db.prepare(`
                SELECT COALESCE(NULLIF(d.name, ''), u.department, '') AS dept_name,
                       COALESCE(u.dept_access_mode, 'own') AS dept_access_mode,
                       u.allowed_departments
                FROM users u
                LEFT JOIN departments d ON d.id = u.department_id
                WHERE u.id = ?
                LIMIT 1
            `).get(userId);

            if (uRow) {
                userDept = String(uRow.dept_name || '').trim();
                const rawMode = String(uRow.dept_access_mode || 'own').trim().toLowerCase();
                if (rawMode === 'all' || rawMode === 'custom' || rawMode === 'own') {
                    accessMode = rawMode;
                }
                extraDepts = parseAllowedDepartments(uRow.allowed_departments);
            }
        }

        if (accessMode === 'all') {
            return {
                restricted: false,
                mode: 'all',
                userDepartment: userDept,
                allowedDepartments: [],
                allowedSet: null
            };
        }

        const combined = [];
        const seen = new Set();
        if (userDept) {
            seen.add(userDept.toLowerCase());
            combined.push(userDept);
        }
        if (accessMode === 'custom' || extraDepts.length > 0) {
            for (const d of extraDepts) {
                const k = d.toLowerCase();
                if (!seen.has(k)) {
                    seen.add(k);
                    combined.push(d);
                }
            }
        }

        return {
            restricted: true,
            mode: accessMode,
            userDepartment: userDept,
            allowedDepartments: combined,
            allowedSet: seen
        };
    } catch (err) {
        console.warn('getUserDepartmentScope warning:', err.message);
        return {
            restricted: false,
            mode: 'all',
            userDepartment: '',
            allowedDepartments: [],
            allowedSet: null
        };
    }
}

/**
 * Filter a list of employee/manager user objects against a resolved department scope.
 */
function filterUsersByDeptScope(usersList, scope) {
    if (!Array.isArray(usersList)) return [];
    if (!scope || !scope.restricted || scope.mode === 'all' || !scope.allowedSet) {
        return usersList;
    }
    if (scope.allowedSet.size === 0) {
        return [];
    }
    return usersList.filter(u => {
        const dept = String(u.department || u.dept_name || '').trim().toLowerCase();
        return dept && scope.allowedSet.has(dept);
    });
}

module.exports = {
    parseAllowedDepartments,
    getUserDepartmentScope,
    filterUsersByDeptScope
};
