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
 * Resolve organization-level department visibility rules for the logged-in user.
 * - If user.role === 'admin' => always full org visibility.
 * - Reads org_dept_access_mode ('all' | 'own' | 'custom') + org_allowed_departments from organizations.
 * - 'all': all org employees visible.
 * - 'own': only user's own department visible.
 * - 'custom': user's own department + org-wide selected multiple departments visible.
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
        const orgRow = await db.prepare(`
            SELECT COALESCE(dept_restricted, 0) AS dept_restricted,
                   COALESCE(org_dept_access_mode, CASE WHEN COALESCE(dept_restricted, 0) = 1 THEN 'own' ELSE 'all' END) AS org_dept_access_mode,
                   org_allowed_departments
            FROM organizations
            WHERE id = ?
            LIMIT 1
        `).get(activeOrgId);

        if (!orgRow) {
            return {
                restricted: false,
                mode: 'all',
                userDepartment: '',
                allowedDepartments: [],
                allowedSet: null
            };
        }

        const rawMode = String(orgRow.org_dept_access_mode || (orgRow.dept_restricted ? 'own' : 'all')).trim().toLowerCase();
        const mode = ['all', 'own', 'custom'].includes(rawMode) ? rawMode : (orgRow.dept_restricted ? 'own' : 'all');

        if (mode === 'all') {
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
        if (userId) {
            const uRow = await db.prepare(`
                SELECT COALESCE(NULLIF(d.name, ''), u.department, '') AS dept_name
                FROM users u
                LEFT JOIN departments d ON d.id = u.department_id
                WHERE u.id = ?
                LIMIT 1
            `).get(userId);
            if (uRow && uRow.dept_name) {
                userDept = String(uRow.dept_name).trim();
            }
        }

        const combined = [];
        const seen = new Set();
        if (userDept) {
            seen.add(userDept.toLowerCase());
            combined.push(userDept);
        }

        if (mode === 'custom') {
            const orgAllowed = parseAllowedDepartments(orgRow.org_allowed_departments);
            for (const d of orgAllowed) {
                const k = d.toLowerCase();
                if (!seen.has(k)) {
                    seen.add(k);
                    combined.push(d);
                }
            }
        }

        return {
            restricted: true,
            mode,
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
