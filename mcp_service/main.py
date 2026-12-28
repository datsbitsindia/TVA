import os
import re
import json
import inspect
from pathlib import Path
import mysql.connector
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel
from typing import Optional, Any, Dict, List, Union
from dotenv import load_dotenv
from fastmcp import FastMCP

# Load environment variables from parent root .env if present, then local .env
ROOT_ENV_PATH = Path(__file__).resolve().parent.parent / ".env"
if ROOT_ENV_PATH.exists():
    load_dotenv(dotenv_path=ROOT_ENV_PATH)
load_dotenv()

# MySQL Database connection configuration
DB_HOST = os.getenv("DB_HOST", "localhost")
DB_USER = os.getenv("DB_USER", "root")
DB_PASSWORD = os.getenv("DB_PASSWORD", "")
DB_NAME = os.getenv("DB_NAME", "tva_db")
DB_PORT = int(os.getenv("DB_PORT", 3306))


def get_db_connection():
    try:
        conn = mysql.connector.connect(
            host=DB_HOST,
            user=DB_USER,
            password=DB_PASSWORD,
            database=DB_NAME,
            port=DB_PORT
        )
        return conn
    except Exception as e:
        print(f"Database Connection Error: {e}")
        return None


# Initialize FastMCP App
mcp = FastMCP("TVA Python Tools")

STATUS_STR_TO_NUM = {'pending': 0, 'in progress': 1, 'completed': 2, 'cancelled': 3, 'closed': 3}
STATUS_NUM_TO_STR = {0: 'Pending', 1: 'In Progress', 2: 'Completed', 3: 'Closed', 4: 'Planned', 5: 'Generated', 6: 'Missed'}
PRIORITY_STR_TO_NUM = {
    'low': 0,
    'medium': 1, 'normal': 1,
    'high': 2, 'hi': 2, 'hi priority': 2, 'very high': 2, 'higher': 2,
    'critical': 3, 'urgent': 3, 'highest': 3
}
PRIORITY_NUM_TO_STR = {0: 'Low', 1: 'Medium', 2: 'High', 3: 'Critical'}

TABLE_PREFIX = os.getenv("TABLE_PREFIX", "tva_")


def sanitize_prefix(table_prefix: Optional[str] = None) -> str:
    raw = (table_prefix or TABLE_PREFIX or "tva_").strip()
    cleaned = re.sub(r"[^a-zA-Z0-9_]", "", raw)
    return cleaned or "tva_"


def get_table_name(conn, base_name: str, table_prefix: Optional[str] = None) -> str:
    """Find actual table name in MySQL database using the active app prefix (default tva_)."""
    active_prefix = sanitize_prefix(table_prefix)
    try:
        cursor = conn.cursor()
        prefixed = f"{active_prefix}{base_name}"
        cursor.execute(
            "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=%s AND TABLE_NAME IN (%s, %s)",
            (DB_NAME, prefixed, base_name)
        )
        rows = cursor.fetchall()
        cursor.close()
        found_names = [r[0] for r in rows]
        if prefixed in found_names:
            return prefixed
        if base_name in found_names:
            return base_name
    except Exception as e:
        print(f"Table resolver error: {e}")
    return f"{active_prefix}{base_name}"


def table_exists(conn, table_name: str) -> bool:
    try:
        cursor = conn.cursor()
        cursor.execute(
            "SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA=%s AND TABLE_NAME=%s LIMIT 1",
            (DB_NAME, table_name)
        )
        row = cursor.fetchone()
        cursor.close()
        return bool(row)
    except Exception:
        return False


def resolve_org_id(conn, user: Dict[str, Any], table_prefix: Optional[str] = None) -> int:
    """Resolve trusted organization_id from session payload or look up from user row."""
    raw_org = user.get("organization_id")
    if raw_org is not None and str(raw_org).strip().isdigit() and int(raw_org) > 0:
        return int(raw_org)

    uid = user.get("id")
    if conn and uid:
        try:
            u_tbl = get_table_name(conn, "users", table_prefix)
            cursor = conn.cursor(dictionary=True)
            cursor.execute(f"SELECT organization_id FROM `{u_tbl}` WHERE id = %s LIMIT 1", (int(uid),))
            row = cursor.fetchone()
            cursor.close()
            if row and row.get("organization_id"):
                return int(row["organization_id"])
        except Exception:
            pass
    return 1


def resolve_user_dept_scope(conn, organization_id: int, requesting_user_id: Optional[int] = None,
                            requesting_user_role: Optional[str] = None, table_prefix: Optional[str] = None) -> Optional[set]:
    """Return lowercase set of allowed departments based on org-level settings; None means unrestricted."""
    if not conn or not requesting_user_id:
        return None
    if (requesting_user_role or "").strip().lower() == "admin":
        return None

    try:
        o_tbl = get_table_name(conn, "organizations", table_prefix)
        u_tbl = get_table_name(conn, "users", table_prefix)
        d_tbl = get_table_name(conn, "departments", table_prefix)
        cursor = conn.cursor(dictionary=True)

        cursor.execute(f"SHOW COLUMNS FROM `{o_tbl}` LIKE 'dept_restricted'")
        if not cursor.fetchone():
            cursor.close()
            return None

        cursor.execute(f"SHOW COLUMNS FROM `{o_tbl}` LIKE 'org_dept_access_mode'")
        has_org_mode = bool(cursor.fetchone())
        extra_org_cols = ", COALESCE(org_dept_access_mode, CASE WHEN COALESCE(dept_restricted, 0) = 1 THEN 'own' ELSE 'all' END) AS org_dept_access_mode, org_allowed_departments" if has_org_mode else ""

        cursor.execute(f"SELECT COALESCE(dept_restricted, 0) AS dept_restricted {extra_org_cols} FROM `{o_tbl}` WHERE id = %s LIMIT 1", (organization_id,))
        org_row = cursor.fetchone()
        if not org_row:
            cursor.close()
            return None

        raw_mode = str(org_row.get("org_dept_access_mode") or ("own" if int(org_row.get("dept_restricted") or 0) else "all")).strip().lower()
        mode = raw_mode if raw_mode in ("all", "own", "custom") else ("own" if int(org_row.get("dept_restricted") or 0) else "all")
        if mode == "all":
            cursor.close()
            return None

        dept_join = f"LEFT JOIN `{d_tbl}` d ON d.id = u.department_id" if table_exists(conn, d_tbl) else ""
        dept_col = "COALESCE(NULLIF(d.name, ''), u.department, '') AS dept_name" if table_exists(conn, d_tbl) else "COALESCE(u.department, '') AS dept_name"
        cursor.execute(f"SELECT {dept_col} FROM `{u_tbl}` u {dept_join} WHERE u.id = %s LIMIT 1", (int(requesting_user_id),))
        u_row = cursor.fetchone()
        cursor.close()

        allowed = set()
        if u_row:
            own_dept = str(u_row.get("dept_name") or "").strip().lower()
            if own_dept:
                allowed.add(own_dept)

        raw_extra = org_row.get("org_allowed_departments")
        if mode == "custom" and raw_extra and str(raw_extra).strip():
            extra_list = []
            raw_str = str(raw_extra).strip()
            if raw_str.startswith("["):
                try:
                    parsed = json.loads(raw_str)
                    if isinstance(parsed, list):
                        extra_list = parsed
                except Exception:
                    extra_list = raw_str.split(",")
            else:
                extra_list = raw_str.split(",")
            for item in extra_list:
                val = str(item or "").strip().lower()
                if val:
                    allowed.add(val)

        return allowed
    except Exception as e:
        print("resolve_user_dept_scope error:", e)
        return None


def fetch_org_members_internal(conn, organization_id: int, table_prefix: Optional[str] = None,
                               requesting_user_id: Optional[int] = None, requesting_user_role: Optional[str] = None,
                               assignable_only: bool = True) -> List[Dict[str, Any]]:
    """Fetch active members strictly belonging to the given organization_id and visible under department rules."""
    u_tbl = get_table_name(conn, "users", table_prefix)
    uo_tbl = get_table_name(conn, "user_organizations", table_prefix)
    d_tbl = get_table_name(conn, "departments", table_prefix)
    des_tbl = get_table_name(conn, "designations", table_prefix)
    has_d = table_exists(conn, d_tbl)
    has_des = table_exists(conn, des_tbl)
    dept_expr = "COALESCE(NULLIF(d.name, ''), u.department, '') AS department" if has_d else "COALESCE(u.department, '') AS department"
    dept_join = f"LEFT JOIN `{d_tbl}` d ON d.id = u.department_id" if has_d else ""
    des_expr = "COALESCE(NULLIF(des.name, ''), u.designation, '') AS designation" if has_des else "COALESCE(u.designation, '') AS designation"
    des_join = f"LEFT JOIN `{des_tbl}` des ON des.id = u.designation_id" if has_des else ""
    role_filter = "AND u.role IN ('employee', 'manager')" if assignable_only else ""
    cursor = conn.cursor(dictionary=True)

    if table_exists(conn, uo_tbl):
        cursor.execute(f"""
            SELECT DISTINCT u.id, u.name, u.email, u.role, {dept_expr}, {des_expr}
            FROM `{u_tbl}` u
            {dept_join}
            {des_join}
            WHERE u.active = 1
              {role_filter}
              AND (u.organization_id = %s OR u.id IN (SELECT user_id FROM `{uo_tbl}` WHERE organization_id = %s))
            ORDER BY u.name
        """, (organization_id, organization_id))
    else:
        cursor.execute(f"""
            SELECT u.id, u.name, u.email, u.role, {dept_expr}, {des_expr}
            FROM `{u_tbl}` u
            {dept_join}
            {des_join}
            WHERE u.active = 1 {role_filter} AND u.organization_id = %s
            ORDER BY u.name
        """, (organization_id,))

    members = cursor.fetchall() or []
    cursor.close()

    allowed_depts = resolve_user_dept_scope(conn, organization_id, requesting_user_id, requesting_user_role, table_prefix)
    if allowed_depts is not None:
        members = [m for m in members if str(m.get("department") or "").strip().lower() in allowed_depts]

    return members


def format_member_choices_hint(members: List[Dict[str, Any]]) -> str:
    if not members:
        return "None"
    parts = []
    for m in members:
        desig = str(m.get("designation") or "").strip()
        dept = str(m.get("department") or "").strip()
        role = str(m.get("role") or "employee").strip()
        meta = [role]
        if desig:
            meta.append(desig)
        if dept:
            meta.append(dept)
        parts.append(f"{m['name']} ({', '.join(meta)})")
    return ", ".join(parts)


def find_org_member_by_query(conn, query_text: str, organization_id: int, table_prefix: Optional[str] = None,
                             requesting_user_id: Optional[int] = None, requesting_user_role: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """Resolve a single user by email or name strictly within the given organization_id and allowed department visibility."""
    if not query_text or not str(query_text).strip():
        return None
    q = str(query_text).strip().lower()
    visible_members = fetch_org_members_internal(conn, organization_id, table_prefix, requesting_user_id, requesting_user_role)

    for m in visible_members:
        if str(m.get("email") or "").strip().lower() == q or str(m.get("name") or "").strip().lower() == q:
            return m
    for m in visible_members:
        if q in str(m.get("email") or "").strip().lower() or q in str(m.get("name") or "").strip().lower():
            return m
    return None


def resolve_org_members_by_query(conn, query_input: Optional[Union[str, List[str]]], organization_id: int,
                                 table_prefix: Optional[str] = None, requesting_user_id: Optional[int] = None,
                                 requesting_user_role: Optional[str] = None):
    """Resolve one or many assignable org members from names, emails, or role/designation groups (e.g. 'all developers')."""
    visible_members = fetch_org_members_internal(conn, organization_id, table_prefix, requesting_user_id, requesting_user_role, assignable_only=True)
    if query_input is None:
        return [], [], visible_members

    raw_items: List[str] = []
    if isinstance(query_input, list):
        for el in query_input:
            if el is not None and str(el).strip():
                raw_items.append(str(el).strip())
    else:
        raw_str = str(query_input).strip()
        if raw_str.startswith("[") and raw_str.endswith("]"):
            try:
                parsed = json.loads(raw_str)
                if isinstance(parsed, list):
                    raw_items = [str(x).strip() for x in parsed if x is not None and str(x).strip()]
            except Exception:
                pass
        if not raw_items and raw_str:
            raw_items = [part.strip() for part in re.split(r"[,;\n]+", raw_str) if part.strip()]

    # Split "ashish and chintan" unless it's a group phrase
    tokens: List[str] = []
    for item in raw_items:
        if re.search(r"\b(?:and|&)\b", item, flags=re.IGNORECASE):
            sub_parts = [p.strip() for p in re.split(r"\s+(?:and|&)\s+", item, flags=re.IGNORECASE) if p.strip()]
            tokens.extend(sub_parts)
        else:
            tokens.append(item)

    matched: List[Dict[str, Any]] = []
    seen_ids = set()
    unmatched: List[str] = []

    def add_member(m_row):
        uid = int(m_row["id"])
        if uid not in seen_ids:
            seen_ids.add(uid)
            matched.append(m_row)

    for tok in tokens:
        q = re.sub(r"\s+", " ", tok.strip().lower())
        if not q:
            continue

        # 1. Exact email or exact name
        exact = [m for m in visible_members if str(m.get("email") or "").strip().lower() == q or str(m.get("name") or "").strip().lower() == q]
        if exact:
            for m in exact:
                add_member(m)
            continue

        # 2. Whole-team group keywords
        if q in ("all", "everyone", "all members", "all team", "all team members", "all staff", "entire team", "all users"):
            if visible_members:
                for m in visible_members:
                    add_member(m)
            else:
                unmatched.append(tok)
            continue

        if q in ("all employees", "employees", "all employee", "employee"):
            emps = [m for m in visible_members if str(m.get("role") or "").strip().lower() == "employee"]
            if emps:
                for m in emps:
                    add_member(m)
            else:
                unmatched.append(tok)
            continue

        if q in ("all managers", "managers", "all manager", "manager"):
            mgrs = [m for m in visible_members if str(m.get("role") or "").strip().lower() == "manager"]
            if mgrs:
                for m in mgrs:
                    add_member(m)
            else:
                unmatched.append(tok)
            continue

        # 3. Designation / department keyword or plural group ("all developers", "developers", "software team")
        cleaned_group = re.sub(r"^(?:all|every|the)\s+", "", q)
        cleaned_group = re.sub(r"\s+(?:team|members?|staff|group|dept|department)$", "", cleaned_group).strip()
        singular = cleaned_group[:-1] if len(cleaned_group) > 3 and cleaned_group.endswith("s") else cleaned_group

        group_hits = []
        if cleaned_group:
            for m in visible_members:
                desig = str(m.get("designation") or "").strip().lower()
                dept = str(m.get("department") or "").strip().lower()
                role = str(m.get("role") or "").strip().lower()
                if (cleaned_group in desig or (singular and singular in desig)
                        or cleaned_group == dept or (singular and singular == dept)
                        or (cleaned_group in dept and len(cleaned_group) >= 3)
                        or cleaned_group == role or (singular and singular == role)):
                    group_hits.append(m)

        if group_hits:
            for m in group_hits:
                add_member(m)
            continue

        # 4. Partial name or email match for individual name lookups
        name_hits = [m for m in visible_members if q in str(m.get("email") or "").strip().lower() or q in str(m.get("name") or "").strip().lower()]
        if name_hits:
            for m in name_hits:
                add_member(m)
            continue

        unmatched.append(tok)

    return matched, unmatched, visible_members


def resolve_task_by_id_or_number(conn, task_id_val: int, organization_id: int, table_prefix: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """Look up a task within organization_id by DB id first, then fallback to org task_number."""
    t_tbl = get_table_name(conn, "tasks", table_prefix)
    cursor = conn.cursor(dictionary=True)
    cursor.execute(f"SELECT * FROM `{t_tbl}` WHERE id = %s AND organization_id = %s LIMIT 1", (int(task_id_val), organization_id))
    row = cursor.fetchone()
    if not row:
        cursor.execute(f"SHOW COLUMNS FROM `{t_tbl}` LIKE 'task_number'")
        if cursor.fetchone():
            cursor.execute(f"SELECT * FROM `{t_tbl}` WHERE task_number = %s AND organization_id = %s LIMIT 1", (int(task_id_val), organization_id))
            row = cursor.fetchone()
    cursor.close()
    return row


# --- TOOL DEFINITIONS ---

@mcp.tool()
def get_user_tasks(user_id: int, user_role: str = "user", status: Optional[str] = None, priority: Optional[str] = None,
                   task_type: Optional[str] = None, start_date: Optional[str] = None, end_date: Optional[str] = None,
                   date_field: Optional[str] = "either", organization_id: int = 1, table_prefix: Optional[str] = None) -> dict:
    """Fetch tasks matching the Dashboard UI strictly scoped to the user's organization."""
    conn = get_db_connection()
    if not conn:
        return {"error": "Database connection failed."}

    try:
        t_tbl = get_table_name(conn, "tasks", table_prefix)
        p_tbl = get_table_name(conn, "projects", table_prefix)
        u_tbl = get_table_name(conn, "users", table_prefix)
        a_tbl = get_table_name(conn, "task_assignees", table_prefix)

        cursor = conn.cursor(dictionary=True)
        assignees_subquery = f"COALESCE((SELECT GROUP_CONCAT(ta.user_id) FROM `{a_tbl}` ta WHERE ta.task_id=t.id), t.assigned_to)"

        query = f"""SELECT t.id, t.title, t.description, t.priority, t.status, t.due_date, t.created_at, t.created_by, t.assigned_to,
                           p.name as project_name, u_creator.name as created_by_name,
                           (SELECT GROUP_CONCAT(u.name SEPARATOR ', ') FROM `{u_tbl}` u WHERE FIND_IN_SET(u.id, {assignees_subquery}) > 0) as assigned_to_names
                   FROM `{t_tbl}` t
                   LEFT JOIN `{p_tbl}` p ON t.project_id = p.id
                   LEFT JOIN `{u_tbl}` u_creator ON t.created_by = u_creator.id
                   WHERE t.organization_id = %s"""
        params = [organization_id]

        # Map task_type to Dashboard UI Tabs (Default: 'todo' = To Do tab/Tasks assigned to me)
        t_type = (task_type or 'todo').lower().strip()
        if t_type in ['assigned', 'assigned-by-me', 'assigned_by_me', 'assigned_out', 'assigned-out']:
            query += f" AND t.created_by = %s AND (FIND_IN_SET(%s, {assignees_subquery}) = 0 OR t.assigned_to IS NULL)"
            params.extend([user_id, str(user_id)])
        elif t_type in ['all', 'both']:
            if (user_role or '').lower().strip() != 'admin':
                query += f" AND (FIND_IN_SET(%s, {assignees_subquery}) > 0 OR t.created_by = %s)"
                params.extend([str(user_id), user_id])
        else:
            query += f" AND FIND_IN_SET(%s, {assignees_subquery}) > 0"
            params.append(str(user_id))

        # Map status filter to UI dropdown / stats
        if status:
            s_lower = status.lower().strip()
            if s_lower == 'pending':
                query += " AND (t.status IN (0, 4) OR COALESCE(t.status_id, 0) IN (0, 4) OR LOWER(t.status) IN ('pending', 'planned'))"
            elif s_lower in ['in progress', 'in_progress']:
                query += " AND (t.status = 1 OR COALESCE(t.status_id, 0) = 1 OR LOWER(t.status) = 'in progress')"
            elif s_lower == 'completed':
                query += " AND (t.status = 2 OR COALESCE(t.status_id, 0) = 2 OR LOWER(t.status) = 'completed')"
            elif s_lower in ['cancelled', 'canceled', 'closed']:
                query += " AND (t.status = 3 OR COALESCE(t.status_id, 0) = 3 OR LOWER(t.status) IN ('cancelled', 'canceled', 'closed'))"
            elif s_lower == 'overdue':
                query += " AND t.due_date IS NOT NULL AND t.due_date < CURDATE() AND COALESCE(t.status_id, 0) NOT IN (2, 3) AND LOWER(CAST(t.status AS CHAR)) NOT IN ('2', '3', 'completed', 'cancelled')"

        if priority:
            p_lower = priority.lower().strip()
            p_num = PRIORITY_STR_TO_NUM.get(p_lower, 1)
            query += " AND (t.priority = %s OR t.priority_id = %s OR LOWER(t.priority) = %s)"
            params.extend([p_num, p_num, p_lower])

        df_mode = (date_field or 'either').lower().strip()

        if start_date and end_date:
            if df_mode in ['created', 'created_at', 'created_date']:
                query += " AND (DATE(t.created_at) BETWEEN %s AND %s)"
                params.extend([start_date, end_date])
            elif df_mode in ['due', 'due_date']:
                query += " AND (t.due_date BETWEEN %s AND %s)"
                params.extend([start_date, end_date])
            else:
                query += " AND (DATE(t.created_at) BETWEEN %s AND %s OR t.due_date BETWEEN %s AND %s)"
                params.extend([start_date, end_date, start_date, end_date])
        elif start_date:
            if df_mode in ['created', 'created_at', 'created_date']:
                query += " AND (DATE(t.created_at) >= %s)"
                params.append(start_date)
            elif df_mode in ['due', 'due_date']:
                query += " AND (t.due_date >= %s)"
                params.append(start_date)
            else:
                query += " AND (DATE(t.created_at) >= %s OR t.due_date >= %s)"
                params.extend([start_date, start_date])
        elif end_date:
            if df_mode in ['created', 'created_at', 'created_date']:
                query += " AND (DATE(t.created_at) <= %s)"
                params.append(end_date)
            elif df_mode in ['due', 'due_date']:
                query += " AND (t.due_date <= %s)"
                params.append(end_date)
            else:
                query += " AND (DATE(t.created_at) <= %s OR t.due_date <= %s)"
                params.extend([end_date, end_date])

        query += " ORDER BY t.created_at DESC, t.id DESC LIMIT 50"
        cursor.execute(query, tuple(params))
        tasks = cursor.fetchall()

        for t in tasks:
            t["status_str"] = STATUS_NUM_TO_STR.get(t["status"], str(t["status"]) if t["status"] is not None else "Pending")
            t["priority_str"] = PRIORITY_NUM_TO_STR.get(t["priority"], str(t["priority"]) if t["priority"] is not None else "Medium")
            t["due_date"] = str(t["due_date"]) if t["due_date"] else "No Due Date"
            t["created_at"] = str(t["created_at"])[:10] if t["created_at"] else "N/A"

        return {
            "count": len(tasks),
            "applied_filter": {
                "user_id": user_id,
                "organization_id": organization_id,
                "task_type": task_type or "all",
                "status": status or "all",
                "priority": priority or "all"
            },
            "tasks": tasks
        }
    except Exception as e:
        return {"error": str(e)}
    finally:
        conn.close()


@mcp.tool()
def get_task_details(task_id: int, organization_id: int = 1, table_prefix: Optional[str] = None) -> dict:
    """Fetch complete details of a specific task by Task ID strictly within the active organization."""
    conn = get_db_connection()
    if not conn:
        return {"error": "Database connection failed."}

    try:
        t_tbl = get_table_name(conn, "tasks", table_prefix)
        p_tbl = get_table_name(conn, "projects", table_prefix)
        u_tbl = get_table_name(conn, "users", table_prefix)

        cursor = conn.cursor(dictionary=True)
        cursor.execute(f"""
            SELECT t.id, t.title, t.description, t.priority, t.status, t.due_date, t.created_at,
                   p.name as project_name, u_creator.name as created_by_name,
                   (SELECT GROUP_CONCAT(u.name SEPARATOR ', ') FROM `{u_tbl}` u WHERE FIND_IN_SET(u.id, t.assigned_to) > 0) as assigned_to_names
            FROM `{t_tbl}` t
            LEFT JOIN `{p_tbl}` p ON t.project_id = p.id
            LEFT JOIN `{u_tbl}` u_creator ON t.created_by = u_creator.id
            WHERE t.id = %s AND t.organization_id = %s
        """, (task_id, organization_id))
        task = cursor.fetchone()
        if not task:
            return {"error": f"Task ID {task_id} not found in this organization."}

        task["status_str"] = STATUS_NUM_TO_STR.get(task["status"], str(task["status"]) if task["status"] is not None else "Pending")
        task["priority_str"] = PRIORITY_NUM_TO_STR.get(task["priority"], str(task["priority"]) if task["priority"] is not None else "Medium")
        task["due_date"] = str(task["due_date"]) if task["due_date"] else None
        task["created_at"] = str(task["created_at"]) if task["created_at"] else None
        return {"task": task}
    except Exception as e:
        return {"error": str(e)}
    finally:
        conn.close()


def resolve_project_id(conn, project_name_input: Optional[str], organization_id: int = 1, table_prefix: Optional[str] = None) -> Optional[int]:
    """Resolve active project ID strictly within the caller's organization_id."""
    if not conn or not project_name_input or not str(project_name_input).strip():
        return None

    try:
        p_tbl = get_table_name(conn, "projects", table_prefix)
        cursor = conn.cursor(dictionary=True)
        p_clean = str(project_name_input).strip()
        active_cond = "AND organization_id = %s AND COALESCE(status, '') NOT IN (2, 3, '2', '3', 'Completed', 'Cancelled') AND COALESCE(status_id, 0) NOT IN (2, 3)"

        # 1. Direct LIKE %name%
        cursor.execute(f"SELECT id FROM `{p_tbl}` WHERE name LIKE %s {active_cond} LIMIT 1", (f"%{p_clean}%", organization_id))
        r = cursor.fetchone()
        if r:
            return r["id"]

        # 1b. Space-insensitive & punctuation-agnostic search
        p_nospace = p_clean.replace('.', '').replace(',', '').replace(' ', '').replace('-', '').replace('_', '').lower()
        cursor.execute(
            f"SELECT id FROM `{p_tbl}` WHERE LOWER(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(name, ' ', ''), '-', ''), '_', ''), '.', ''), ',', '')) LIKE %s {active_cond} LIMIT 1",
            (f"%{p_nospace}%", organization_id)
        )
        r = cursor.fetchone()
        if r:
            return r["id"]

        # 2. Tokenized word search
        words = [w.strip() for w in p_clean.replace('-', ' ').replace('_', ' ').split() if len(w.strip()) >= 2]
        for w in words:
            cursor.execute(
                f"SELECT id FROM `{p_tbl}` WHERE (name LIKE %s OR %s LIKE CONCAT('%%', name, '%%')) AND name <> 'Self Task' {active_cond} LIMIT 1",
                (f"%{w}%", w, organization_id)
            )
            r = cursor.fetchone()
            if r:
                return r["id"]

        # 3. SOUNDEX Phonetic Match within org
        for w in words:
            try:
                cursor.execute(
                    f"SELECT id FROM `{p_tbl}` WHERE SOUNDEX(name) = SOUNDEX(%s) AND name <> 'Self Task' {active_cond} LIMIT 1",
                    (w, organization_id)
                )
                r = cursor.fetchone()
                if r:
                    return r["id"]
            except Exception:
                pass

        return None
    except Exception as e:
        print("resolve_project_id error:", e)
        return None


def fetch_active_projects_internal(conn, organization_id: int = 1, table_prefix: Optional[str] = None) -> list:
    """Internal helper to query active projects strictly scoped to organization_id."""
    try:
        p_tbl = get_table_name(conn, "projects", table_prefix)
        cursor = conn.cursor(dictionary=True)
        cursor.execute(f"""
            SELECT id, name, status, start_date, end_date
            FROM `{p_tbl}`
            WHERE organization_id = %s
              AND COALESCE(status, '') NOT IN (2, 3, '2', '3', 'Completed', 'Cancelled')
              AND COALESCE(status_id, 0) NOT IN (2, 3)
              AND name <> 'Self Task'
            ORDER BY name ASC
        """, (organization_id,))
        projects = cursor.fetchall() or []
        for p in projects:
            p["start_date"] = str(p["start_date"]) if p.get("start_date") else None
            p["end_date"] = str(p["end_date"]) if p.get("end_date") else None
        return projects
    except Exception as e:
        print("fetch_active_projects_internal error:", e)
        return []


@mcp.tool()
def get_active_projects(user_id: int, user_role: str = "user", organization_id: int = 1, table_prefix: Optional[str] = None) -> dict:
    """Fetch all active (in-progress/pending) projects strictly for the user's organization."""
    conn = get_db_connection()
    if not conn:
        return {"error": "Database connection failed."}

    try:
        projects = fetch_active_projects_internal(conn, organization_id, table_prefix)
        return {"projects": projects, "organization_id": organization_id}
    except Exception as e:
        return {"error": str(e)}
    finally:
        conn.close()


@mcp.tool()
def create_new_project(name: str, user_id: int, user_role: str = "user", description: Optional[str] = None,
                       start_date: Optional[str] = None, end_date: Optional[str] = None,
                       manager_name_or_email: Optional[str] = None, organization_id: int = 1, table_prefix: Optional[str] = None) -> dict:
    u_role = (user_role or "user").lower().strip()
    if u_role != 'admin':
        return {
            "error": "⚠️ Access Denied: Only Admins have permission to create new projects."
        }

    conn = get_db_connection()
    if not conn:
        return {"error": "Database connection failed."}

    try:
        p_tbl = get_table_name(conn, "projects", table_prefix)
        cursor = conn.cursor(dictionary=True)

        cursor.execute(
            f"SELECT id FROM `{p_tbl}` WHERE organization_id = %s AND LOWER(name) = %s AND COALESCE(status, '') NOT IN (2, 3, '2', '3', 'Completed', 'Cancelled') LIMIT 1",
            (organization_id, name.lower().strip())
        )
        if cursor.fetchone():
            return {"error": f"Project '{name}' already exists in this organization and is currently active."}

        manager_id = str(user_id)
        if manager_name_or_email and str(manager_name_or_email).strip():
            mgr_row = find_org_member_by_query(conn, manager_name_or_email, organization_id, table_prefix)
            if mgr_row:
                manager_id = str(mgr_row["id"])
            else:
                members = fetch_org_members_internal(conn, organization_id, table_prefix)
                member_names = ", ".join([m["name"] for m in members]) or "None"
                return {"error": f"Manager '{manager_name_or_email}' was not found in this organization. Valid members are: {member_names}."}

        s_id = 4
        cursor.execute(f"""
            INSERT INTO `{p_tbl}` (name, description, start_date, end_date, created_by, manager_id, status, status_id, organization_id)
            VALUES (%s, %s, %s, %s, %s, %s, 'Planned', %s, %s)
        """, (name.strip(), description or f"Project {name}", start_date or None, end_date or None, user_id, manager_id, s_id, organization_id))
        conn.commit()

        project_id = cursor.lastrowid
        return {
            "message": f"✅ Project '{name}' (ID: #{project_id}) created successfully!",
            "project": {
                "id": project_id,
                "name": name.strip(),
                "description": description or f"Project {name}",
                "start_date": start_date,
                "end_date": end_date,
                "status": "Planned",
                "manager_id": manager_id,
                "organization_id": organization_id
            }
        }
    except Exception as e:
        return {"error": f"Failed to create project: {str(e)}"}
    finally:
        conn.close()


@mcp.tool()
def get_project_health_report(project_name: str, user_id: int, user_role: str = "user", organization_id: int = 1, table_prefix: Optional[str] = None) -> dict:
    """Get comprehensive progress, task metrics, completion %, and status of a specific project within the user's organization."""
    conn = get_db_connection()
    if not conn:
        return {"error": "Database connection failed."}

    try:
        p_tbl = get_table_name(conn, "projects", table_prefix)
        t_tbl = get_table_name(conn, "tasks", table_prefix)
        u_tbl = get_table_name(conn, "users", table_prefix)

        project_id = resolve_project_id(conn, project_name, organization_id, table_prefix)
        if not project_id:
            active_projs = fetch_active_projects_internal(conn, organization_id, table_prefix)
            p_names = ", ".join([p["name"] for p in active_projs]) or "None"
            return {"error": f"Project '{project_name}' not found in this organization. Active projects: {p_names}."}

        cursor = conn.cursor(dictionary=True)
        cursor.execute(f"SELECT * FROM `{p_tbl}` WHERE id = %s AND organization_id = %s", (project_id, organization_id))
        proj = cursor.fetchone()
        if not proj:
            return {"error": f"Project ID #{project_id} not found in this organization."}

        cursor.execute(f"SELECT status, status_id, due_date FROM `{t_tbl}` WHERE project_id = %s AND organization_id = %s", (project_id, organization_id))
        tasks = cursor.fetchall() or []

        total_tasks = len(tasks)
        completed_tasks = sum(1 for t in tasks if str(t.get("status")).lower() in ['2', 'completed'])
        in_progress_tasks = sum(1 for t in tasks if str(t.get("status")).lower() in ['1', 'in progress'])
        pending_tasks = sum(1 for t in tasks if str(t.get("status")).lower() in ['0', '4', 'pending', 'planned'])

        from datetime import date
        today_str = date.today().isoformat()
        overdue_tasks = sum(
            1 for t in tasks
            if t.get("due_date") and str(t["due_date"]) < today_str and str(t.get("status")).lower() not in ['2', '3', 'completed', 'cancelled']
        )

        completion_rate = round((completed_tasks / total_tasks * 100), 1) if total_tasks > 0 else 0.0

        mgr_ids = [m.strip() for m in str(proj.get("manager_id") or "").split(",") if m.strip()]
        mgr_names = []
        if mgr_ids:
            cursor.execute(f"SELECT name FROM `{u_tbl}` WHERE id IN ({','.join(['%s']*len(mgr_ids))})", tuple(mgr_ids))
            mgr_rows = cursor.fetchall() or []
            mgr_names = [m["name"] for m in mgr_rows]

        return {
            "project_name": proj["name"],
            "status": STATUS_NUM_TO_STR.get(proj.get("status_id"), str(proj.get("status") or "In Progress")),
            "start_date": str(proj.get("start_date")) if proj.get("start_date") else None,
            "end_date": str(proj.get("end_date")) if proj.get("end_date") else None,
            "managers": mgr_names,
            "total_tasks": total_tasks,
            "completed_tasks": completed_tasks,
            "in_progress_tasks": in_progress_tasks,
            "pending_tasks": pending_tasks,
            "overdue_tasks": overdue_tasks,
            "completion_rate_percentage": completion_rate
        }
    except Exception as e:
        return {"error": str(e)}
    finally:
        conn.close()


@mcp.tool()
def get_delayed_projects(user_id: int, user_role: str = "user", organization_id: int = 1, table_prefix: Optional[str] = None) -> dict:
    """Fetch active projects in the user's organization that have overdue tasks or passed deadlines."""
    conn = get_db_connection()
    if not conn:
        return {"error": "Database connection failed."}

    try:
        active_projects = fetch_active_projects_internal(conn, organization_id, table_prefix)
        if not active_projects:
            return {"delayed_projects": []}

        t_tbl = get_table_name(conn, "tasks", table_prefix)
        cursor = conn.cursor(dictionary=True)
        from datetime import date
        today_str = date.today().isoformat()

        delayed = []
        for p in active_projects:
            p_id = p["id"]
            cursor.execute(f"""
                SELECT COUNT(*) as cnt FROM `{t_tbl}`
                WHERE project_id = %s AND organization_id = %s AND due_date IS NOT NULL AND due_date < %s
                  AND COALESCE(status, '') NOT IN (2, 3, '2', '3', 'Completed', 'Cancelled')
            """, (p_id, organization_id, today_str))
            res = cursor.fetchone()
            overdue_cnt = res["cnt"] if res else 0

            is_past_end_date = p.get("end_date") and str(p["end_date"]) < today_str

            if overdue_cnt > 0 or is_past_end_date:
                delayed.append({
                    "id": p["id"],
                    "name": p["name"],
                    "end_date": p.get("end_date"),
                    "overdue_tasks_count": overdue_cnt,
                    "is_past_deadline": bool(is_past_end_date)
                })

        return {"delayed_projects": delayed}
    except Exception as e:
        return {"error": str(e)}
    finally:
        conn.close()


@mcp.tool()
def create_new_task(title: str, user_id: int, user_role: str = "user", description: Optional[str] = None, priority: Optional[str] = "Medium",
                    assigned_to_email: Optional[str] = None, assigned_to_emails: Optional[Union[str, List[str]]] = None,
                    project_name: Optional[str] = None, due_date: Optional[str] = None,
                    organization_id: int = 1, table_prefix: Optional[str] = None) -> dict:
    """Create a new task for one or multiple assignees (or a role/designation group like 'all developers') within the user's organization."""
    conn = get_db_connection()
    if not conn:
        return {"error": "Database connection failed."}

    try:
        u_tbl = get_table_name(conn, "users", table_prefix)
        t_tbl = get_table_name(conn, "tasks", table_prefix)
        p_tbl = get_table_name(conn, "projects", table_prefix)
        a_tbl = get_table_name(conn, "task_assignees", table_prefix)
        c_tbl = get_table_name(conn, "organization_task_counters", table_prefix)
        n_tbl = get_table_name(conn, "notifications", table_prefix)

        cursor = conn.cursor(dictionary=True)
        assignee_query = assigned_to_emails if assigned_to_emails else assigned_to_email
        assigned_users: List[Dict[str, Any]] = []

        if assignee_query and (isinstance(assignee_query, list) or str(assignee_query).strip()):
            matched, unmatched, visible_members = resolve_org_members_by_query(
                conn, assignee_query, organization_id, table_prefix, user_id, user_role
            )
            if unmatched or not matched:
                bad = ", ".join(unmatched) if unmatched else str(assignee_query)
                return {
                    "error": f"Could not resolve team member(s)/group '{bad}' within your allowed department scope. Visible assignable members: {format_member_choices_hint(visible_members)}."
                }
            assigned_users = matched
        else:
            cursor.execute(f"SELECT id, name FROM `{u_tbl}` WHERE id = %s LIMIT 1", (user_id,))
            self_row = cursor.fetchone()
            assigned_users = [{"id": user_id, "name": (self_row.get("name") if self_row and self_row.get("name") else "Self")}]

        assigned_to_str = ",".join(str(u["id"]) for u in assigned_users)
        assigned_user_names = ", ".join(str(u["name"]) for u in assigned_users)

        # Strict project resolution scoped by organization_id
        project_id = None
        resolved_project_name = "Self Task"
        if project_name and str(project_name).strip():
            project_id = resolve_project_id(conn, project_name, organization_id, table_prefix)
            if not project_id:
                active_projs = fetch_active_projects_internal(conn, organization_id, table_prefix)
                p_names = [p["name"] for p in active_projs]
                return {
                    "error": f"Project '{project_name}' does not exist in this organization. Active available projects are: {', '.join(p_names) if p_names else 'Self Task'}. Please specify a valid active project or omit project_name."
                }
            cursor.execute(f"SELECT name FROM `{p_tbl}` WHERE id = %s AND organization_id = %s LIMIT 1", (project_id, organization_id))
            p_row = cursor.fetchone()
            if p_row and p_row.get("name"):
                resolved_project_name = p_row["name"]
        else:
            cursor.execute(f"SELECT id FROM `{p_tbl}` WHERE name = 'Self Task' AND organization_id = %s LIMIT 1", (organization_id,))
            self_proj = cursor.fetchone()
            if self_proj:
                project_id = self_proj["id"]

        # Dynamic checks for column types in tasks table
        cursor.execute(f"SHOW COLUMNS FROM `{t_tbl}` LIKE 'priority'")
        col_row_p = cursor.fetchone()
        is_int_priority = col_row_p and "int" in str(col_row_p["Type"]).lower()

        cursor.execute(f"SHOW COLUMNS FROM `{t_tbl}` LIKE 'status'")
        col_row_s = cursor.fetchone()
        is_int_status = col_row_s and "int" in str(col_row_s["Type"]).lower()

        cursor.execute(f"SHOW COLUMNS FROM `{t_tbl}` LIKE 'task_number'")
        has_task_number = bool(cursor.fetchone())

        final_title = title
        final_description = description or title
        if len(title) > 400:
            final_title = title[:397] + "..."
            final_description = f"Full Title: {title}\n\n{final_description}"

        p_str = (priority or "Medium").strip()
        p_map = {'low': 'Low', 'medium': 'Medium', 'high': 'High', 'critical': 'Critical'}
        p_norm = p_map.get(p_str.lower(), 'Medium')
        p_num = PRIORITY_STR_TO_NUM.get(p_str.lower(), 1)

        p_val = p_num if is_int_priority else p_norm
        s_val = 0 if is_int_status else 'Pending'
        is_self_task = 1 if len(assigned_users) == 1 and str(assigned_users[0]["id"]) == str(user_id) else 0

        next_task_number = 0
        if has_task_number and table_exists(conn, c_tbl):
            try:
                cursor.execute(
                    f"INSERT INTO `{c_tbl}` (organization_id, last_task_number) VALUES (%s, 0) ON DUPLICATE KEY UPDATE organization_id = organization_id",
                    (organization_id,)
                )
                cursor.execute(
                    f"SELECT last_task_number FROM `{c_tbl}` WHERE organization_id = %s FOR UPDATE",
                    (organization_id,)
                )
                c_row = cursor.fetchone()
                next_task_number = (int(c_row["last_task_number"]) if c_row else 0) + 1
                cursor.execute(
                    f"UPDATE `{c_tbl}` SET last_task_number = %s WHERE organization_id = %s",
                    (next_task_number, organization_id)
                )
            except Exception as counter_err:
                print("Counter update note:", counter_err)

        if has_task_number:
            query = f"""INSERT INTO `{t_tbl}` (organization_id, task_number, title, description, priority, priority_id, status, status_id, due_date, created_by, assigned_to, project_id, is_self_task)
                       VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)"""
            cursor.execute(query, (
                organization_id,
                next_task_number,
                final_title,
                final_description,
                p_val,
                p_num,
                s_val,
                0,
                due_date,
                user_id,
                assigned_to_str,
                project_id,
                is_self_task
            ))
        else:
            query = f"""INSERT INTO `{t_tbl}` (organization_id, title, description, priority, priority_id, status, status_id, due_date, created_by, assigned_to, project_id)
                       VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)"""
            cursor.execute(query, (
                organization_id,
                final_title,
                final_description,
                p_val,
                p_num,
                s_val,
                0,
                due_date,
                user_id,
                assigned_to_str,
                project_id
            ))
        new_task_id = cursor.lastrowid

        if len(assigned_users) > 1 and table_exists(conn, a_tbl):
            for au in assigned_users:
                try:
                    cursor.execute(
                        f"INSERT IGNORE INTO `{a_tbl}` (task_id, user_id, status, status_id) VALUES (%s, %s, 0, 0)",
                        (new_task_id, int(au["id"]))
                    )
                except Exception as e:
                    print("task_assignees insert note:", e)

        if table_exists(conn, n_tbl):
            for au in assigned_users:
                if int(au["id"]) != int(user_id):
                    try:
                        cursor.execute(
                            f"INSERT INTO `{n_tbl}` (user_id, message, link) VALUES (%s, %s, %s)",
                            (int(au["id"]), f"New task assigned: {final_title}", f"/tasks/{new_task_id}")
                        )
                    except Exception:
                        pass

        conn.commit()

        return {
            "success": True,
            "taskId": new_task_id,
            "project_name": resolved_project_name,
            "assigned_to_name": assigned_user_names,
            "assigned_count": len(assigned_users),
            "organization_id": organization_id,
            "message": f"Task #{new_task_id} ('{title}') created successfully for {assigned_user_names} in project '{resolved_project_name}'."
        }
    except Exception as e:
        return {"error": str(e)}
    finally:
        conn.close()


@mcp.tool()
def update_task_status(task_id: int, user_id: int, user_role: str = "user", status: str = "Completed",
                       organization_id: int = 1, table_prefix: Optional[str] = None) -> dict:
    """Update status of a task by Task ID strictly within the user's organization."""
    conn = get_db_connection()
    if not conn:
        return {"error": "Database connection failed."}

    try:
        t_tbl = get_table_name(conn, "tasks", table_prefix)
        a_tbl = get_table_name(conn, "task_assignees", table_prefix)

        cursor = conn.cursor(dictionary=True)
        cursor.execute(f"SELECT id, title, created_by, assigned_to FROM `{t_tbl}` WHERE id = %s AND organization_id = %s", (task_id, organization_id))
        task = cursor.fetchone()
        if not task:
            return {"error": f"Task ID {task_id} not found in this organization."}

        cursor.execute(f"SELECT user_id FROM `{a_tbl}` WHERE task_id = %s", (task_id,))
        ta_rows = cursor.fetchall()
        ta_user_ids = [r["user_id"] for r in ta_rows] if ta_rows else []

        assigned_str_ids = [int(x.strip()) for x in str(task["assigned_to"] or "").split(",") if x.strip().isdigit()]
        all_assignee_ids = set(ta_user_ids + assigned_str_ids)

        s_str = (status or "Completed").strip()
        s_map = {'pending': 'Pending', 'in progress': 'In Progress', 'completed': 'Completed', 'cancelled': 'Cancelled', 'closed': 'Cancelled'}
        s_norm = s_map.get(s_str.lower(), 'Completed')
        s_num = STATUS_STR_TO_NUM.get(s_str.lower(), 2)

        is_closing = s_str.lower() in ('closed', 'cancelled')
        is_creator = int(task.get("created_by") or 0) == int(user_id)
        if (user_role or "").lower().strip() != "admin" and user_id not in all_assignee_ids and not (is_closing and is_creator):
            return {
                "error": f"Permission Denied: Only assigned team members or Admin can change status of Task #{task_id} ('{task['title']}'). As a Manager/Creator, you can close, reassign, edit details, delete, or comment on this task."
            }

        cursor.execute(f"SHOW COLUMNS FROM `{t_tbl}` LIKE 'status'")
        col_row_s = cursor.fetchone()
        is_int_status = col_row_s and "int" in str(col_row_s["Type"]).lower()

        cursor.execute(f"SHOW COLUMNS FROM `{a_tbl}` LIKE 'status'")
        col_row_sa = cursor.fetchone()
        is_int_status_a = col_row_sa and "int" in str(col_row_sa["Type"]).lower()

        s_val = s_num if is_int_status else s_norm
        s_val_a = s_num if is_int_status_a else s_norm

        try:
            cursor.execute(f"""
                INSERT INTO `{a_tbl}` (task_id, user_id, status, status_id, completed_at)
                VALUES (%s, %s, %s, %s, CASE WHEN %s = 2 THEN NOW() ELSE NULL END)
                ON DUPLICATE KEY UPDATE status = %s, status_id = %s, completed_at = CASE WHEN %s = 2 THEN NOW() ELSE NULL END
            """, (task_id, user_id, s_val_a, s_num, s_num, s_val_a, s_num, s_num))
        except Exception as e:
            print("task_assignees status update warning:", e)

        cursor.execute(
            f"UPDATE `{t_tbl}` SET status = %s, status_id = %s, completed_at = CASE WHEN %s = 2 THEN NOW() ELSE NULL END, updated_by = %s WHERE id = %s AND organization_id = %s",
            (s_val, s_num, s_num, user_id, task_id, organization_id)
        )
        conn.commit()

        return {
            "success": True,
            "message": f"Task #{task_id} ('{task['title']}') status updated to {STATUS_NUM_TO_STR.get(s_num, 'Completed')}."
        }
    except Exception as e:
        return {"error": str(e)}
    finally:
        conn.close()


@mcp.tool()
def update_task_details(task_id: int, title: Optional[str] = None, description: Optional[str] = None,
                        priority: Optional[str] = None, due_date: Optional[str] = None, project_name: Optional[str] = None,
                        assigned_to_email: Optional[str] = None, assigned_to_emails: Optional[Union[str, List[str]]] = None,
                        append_assignees: bool = False, user_id: Optional[int] = None, user_role: str = "user",
                        organization_id: int = 1, table_prefix: Optional[str] = None) -> dict:
    """Update title, description, priority, due_date, project_name, or assignees (single/multi/group like 'all developers') of an existing task within the active organization."""
    conn = get_db_connection()
    if not conn:
        return {"error": "Database connection failed."}

    try:
        t_tbl = get_table_name(conn, "tasks", table_prefix)
        a_tbl = get_table_name(conn, "task_assignees", table_prefix)
        n_tbl = get_table_name(conn, "notifications", table_prefix)
        task = resolve_task_by_id_or_number(conn, task_id, organization_id, table_prefix)
        if not task:
            return {"error": f"Task ID {task_id} not found in this organization."}

        actual_task_id = int(task["id"])
        cursor = conn.cursor(dictionary=True)

        updates = []
        params = []

        if title:
            updates.append("title = %s")
            params.append(title)
        if description:
            updates.append("description = %s")
            params.append(description)
        if priority:
            p_num = PRIORITY_STR_TO_NUM.get(priority.lower(), 1)
            cursor.execute(f"SHOW COLUMNS FROM `{t_tbl}` LIKE 'priority'")
            col_row_p = cursor.fetchone()
            is_int_priority = col_row_p and "int" in str(col_row_p["Type"]).lower()
            p_map = {'low': 'Low', 'medium': 'Medium', 'high': 'High', 'critical': 'Critical'}
            p_val = p_num if is_int_priority else p_map.get(priority.lower().strip(), 'Medium')
            updates.append("priority = %s, priority_id = %s")
            params.extend([p_val, p_num])
        if due_date:
            updates.append("due_date = %s")
            params.append(due_date)
        if project_name:
            resolved_pid = resolve_project_id(conn, project_name, organization_id, table_prefix)
            if not resolved_pid:
                active_projs = fetch_active_projects_internal(conn, organization_id, table_prefix)
                p_names = ", ".join([p["name"] for p in active_projs]) or "None"
                return {"error": f"Project '{project_name}' not found in this organization. Active projects: {p_names}."}
            updates.append("project_id = %s")
            params.append(resolved_pid)

        assignee_query = assigned_to_emails if assigned_to_emails else assigned_to_email
        resolved_assigned_names = None
        if assignee_query and (isinstance(assignee_query, list) or str(assignee_query).strip()):
            matched, unmatched, visible_members = resolve_org_members_by_query(
                conn, assignee_query, organization_id, table_prefix, user_id, user_role
            )
            if unmatched or not matched:
                bad = ", ".join(unmatched) if unmatched else str(assignee_query)
                return {
                    "error": f"Could not resolve team member(s)/group '{bad}'. Visible assignable members: {format_member_choices_hint(visible_members)}."
                }

            final_ids: List[int] = []
            if append_assignees:
                for raw_id in str(task.get("assigned_to") or "").split(","):
                    if raw_id.strip().isdigit() and int(raw_id.strip()) not in final_ids:
                        final_ids.append(int(raw_id.strip()))
            for m in matched:
                if int(m["id"]) not in final_ids:
                    final_ids.append(int(m["id"]))

            updates.append("assigned_to = %s")
            params.append(",".join(str(uid) for uid in final_ids))
            if user_id:
                is_self_task = 1 if len(final_ids) == 1 and final_ids[0] == int(user_id) else 0
                updates.append("is_self_task = %s")
                params.append(is_self_task)

            if table_exists(conn, a_tbl):
                if not append_assignees:
                    cursor.execute(f"DELETE FROM `{a_tbl}` WHERE task_id = %s", (actual_task_id,))
                if len(final_ids) > 1 or append_assignees:
                    for uid in final_ids:
                        cursor.execute(
                            f"INSERT IGNORE INTO `{a_tbl}` (task_id, user_id, status, status_id) VALUES (%s, %s, 0, 0)",
                            (actual_task_id, uid)
                        )

            if table_exists(conn, n_tbl):
                for m in matched:
                    if not user_id or int(m["id"]) != int(user_id):
                        try:
                            cursor.execute(
                                f"INSERT INTO `{n_tbl}` (user_id, message, link) VALUES (%s, %s, %s)",
                                (int(m["id"]), f"Task #{actual_task_id} assigned to you: {task['title']}", f"/tasks/{actual_task_id}")
                            )
                        except Exception:
                            pass

            resolved_assigned_names = ", ".join(m["name"] for m in matched)

        if not updates:
            return {"message": "No fields specified for update."}

        # Ensure updated_by is a scalar integer so tva_tasks_audit_update never copies multi-ID assigned_to string into INT updated_by
        actor_id = int(user_id) if user_id else (int(task["created_by"]) if str(task.get("created_by") or "").isdigit() else None)
        if actor_id:
            updates.append("updated_by = %s")
            params.append(actor_id)

        params.extend([actual_task_id, organization_id])
        query = f"UPDATE `{t_tbl}` SET {', '.join(updates)} WHERE id = %s AND organization_id = %s"
        cursor.execute(query, tuple(params))
        conn.commit()

        msg = f"Task #{actual_task_id} updated successfully."
        if resolved_assigned_names:
            msg = f"Task #{actual_task_id} updated and assigned to: {resolved_assigned_names}."
        return {
            "success": True,
            "taskId": actual_task_id,
            "assigned_to_names": resolved_assigned_names,
            "message": msg
        }
    except Exception as e:
        return {"error": str(e)}
    finally:
        conn.close()


@mcp.tool()
def delete_task(task_id: int, user_id: Optional[int] = None, organization_id: int = 1, table_prefix: Optional[str] = None) -> dict:
    """Delete a task permanently from the database strictly by its creator and only if not Completed."""
    conn = get_db_connection()
    if not conn:
        return {"error": "Database connection failed."}

    try:
        t_tbl = get_table_name(conn, "tasks", table_prefix)
        cursor = conn.cursor(dictionary=True)
        task = resolve_task_by_id_or_number(conn, task_id, organization_id, table_prefix)
        if not task:
            return {"error": f"Task ID {task_id} not found in this organization."}

        actual_id = int(task["id"])
        is_completed = str(task.get("status") or "").strip().lower() in ("completed", "2") or str(task.get("status_id") or "") == "2"
        if is_completed:
            return {"error": f"Task #{task_id} ('{task['title']}') is Completed and cannot be deleted."}
        if user_id and int(task.get("created_by") or 0) != int(user_id):
            return {"error": f"Only the user who assigned Task #{task_id} can delete it."}

        cursor.execute(f"DELETE FROM `{t_tbl}` WHERE id = %s AND organization_id = %s", (actual_id, organization_id))
        conn.commit()
        return {
            "success": True,
            "message": f"Task #{task_id} ('{task['title']}') deleted successfully."
        }
    except Exception as e:
        return {"error": str(e)}
    finally:
        conn.close()


@mcp.tool()
def reassign_task(task_id: int, user_id: int, assigned_to_email: Optional[str] = None,
                  assigned_to_emails: Optional[Union[str, List[str]]] = None, user_role: str = "user",
                  organization_id: int = 1, table_prefix: Optional[str] = None) -> dict:
    """Reassign or assign a task to one or multiple visible team members (or a group like 'all developers') within the same organization."""
    conn = get_db_connection()
    if not conn:
        return {"error": "Database connection failed."}

    try:
        t_tbl = get_table_name(conn, "tasks", table_prefix)
        a_tbl = get_table_name(conn, "task_assignees", table_prefix)
        f_tbl = get_table_name(conn, "task_forward_logs", table_prefix)

        assignee_query = assigned_to_emails if assigned_to_emails else assigned_to_email
        matched, unmatched, visible_members = resolve_org_members_by_query(
            conn, assignee_query, organization_id, table_prefix, user_id, user_role
        )
        if unmatched or not matched:
            bad = ", ".join(unmatched) if unmatched else str(assignee_query)
            return {"error": f"Could not resolve '{bad}' in your allowed department scope. Visible team members: {format_member_choices_hint(visible_members)}."}

        task = resolve_task_by_id_or_number(conn, task_id, organization_id, table_prefix)
        if not task:
            return {"error": f"Task ID {task_id} not found in this organization."}

        actual_task_id = int(task["id"])
        cursor = conn.cursor(dictionary=True)

        target_ids = [int(m["id"]) for m in matched]
        for tid in target_ids:
            try:
                cursor.execute(
                    f"INSERT INTO `{f_tbl}` (task_id, from_user_id, to_user_id, reason) VALUES (%s, %s, %s, %s)",
                    (actual_task_id, user_id, tid, 'Assigned via AI Assistant')
                )
            except Exception as e:
                print("Forward log insert note:", e)

        if table_exists(conn, a_tbl):
            cursor.execute(f"DELETE FROM `{a_tbl}` WHERE task_id = %s", (actual_task_id,))
            if len(target_ids) > 1:
                for tid in target_ids:
                    try:
                        cursor.execute(
                            f"INSERT IGNORE INTO `{a_tbl}` (task_id, user_id, status, status_id) VALUES (%s, %s, 0, 0)",
                            (actual_task_id, tid)
                        )
                    except Exception as e:
                        print("Task assignees insert note:", e)

        is_self = 1 if len(target_ids) == 1 and target_ids[0] == int(user_id) else 0
        cursor.execute(
            f"UPDATE `{t_tbl}` SET assigned_to = %s, is_self_task = %s, updated_by = %s WHERE id = %s AND organization_id = %s",
            (",".join(str(tid) for tid in target_ids), is_self, user_id, actual_task_id, organization_id)
        )
        conn.commit()

        names_str = ", ".join(m["name"] for m in matched)
        return {
            "success": True,
            "taskId": actual_task_id,
            "assigned_to_names": names_str,
            "message": f"Task #{actual_task_id} ('{task['title']}') assigned to {names_str} successfully."
        }
    except Exception as e:
        return {"error": str(e)}
    finally:
        conn.close()


@mcp.tool()
def add_comment_to_task(task_id: int, user_id: int, message: str,
                        organization_id: int = 1, table_prefix: Optional[str] = None) -> dict:
    """Add a discussion comment or update note to a task strictly within the user's organization."""
    conn = get_db_connection()
    if not conn:
        return {"error": "Database connection failed."}

    try:
        t_tbl = get_table_name(conn, "tasks", table_prefix)
        c_tbl = get_table_name(conn, "comments", table_prefix)

        cursor = conn.cursor(dictionary=True)
        cursor.execute(f"SELECT id, title FROM `{t_tbl}` WHERE id = %s AND organization_id = %s", (task_id, organization_id))
        task = cursor.fetchone()
        if not task:
            return {"error": f"Task ID {task_id} not found in this organization."}

        cursor.execute(f"""
            CREATE TABLE IF NOT EXISTS `{c_tbl}` (
                id INT AUTO_INCREMENT PRIMARY KEY,
                task_id INT NOT NULL,
                user_id INT NOT NULL,
                message TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """)

        cursor.execute(f"INSERT INTO `{c_tbl}` (task_id, user_id, message) VALUES (%s, %s, %s)", (task_id, user_id, message))
        conn.commit()

        return {
            "success": True,
            "message": f"Comment added to Task #{task_id} ('{task['title']}') successfully."
        }
    except Exception as e:
        return {"error": str(e)}
    finally:
        conn.close()


@mcp.tool()
def get_team_members(user_id: Optional[int] = None, user_role: str = "user", organization_id: int = 1, table_prefix: Optional[str] = None) -> dict:
    """Fetch active team members, employees, and managers strictly belonging to the logged-in user's organization and department scope."""
    conn = get_db_connection()
    if not conn:
        return {"error": "Database connection failed."}
    try:
        members = fetch_org_members_internal(conn, organization_id, table_prefix, user_id, user_role)
        return {"count": len(members), "organization_id": organization_id, "members": members, "team": members}
    except Exception as e:
        return {"error": str(e)}
    finally:
        conn.close()


@mcp.tool()
def get_user_productivity_report(user_id: int, organization_id: int = 1, table_prefix: Optional[str] = None) -> dict:
    """Generate a productivity performance report scoped to the user's organization."""
    conn = get_db_connection()
    if not conn:
        return {"error": "Database connection failed."}

    try:
        t_tbl = get_table_name(conn, "tasks", table_prefix)
        cursor = conn.cursor(dictionary=True)
        cursor.execute(f"""
            SELECT
                COUNT(*) as total_assigned,
                SUM(CASE WHEN COALESCE(status_id, 0) = 2 OR LOWER(CAST(status AS CHAR)) IN ('2', 'completed') THEN 1 ELSE 0 END) as completed_count,
                SUM(CASE WHEN due_date IS NOT NULL AND due_date < CURDATE() AND COALESCE(status_id, 0) NOT IN (2, 3) AND LOWER(CAST(status AS CHAR)) NOT IN ('2', '3', 'completed', 'cancelled') THEN 1 ELSE 0 END) as overdue_count
            FROM `{t_tbl}` WHERE organization_id = %s AND FIND_IN_SET(%s, assigned_to) > 0
        """, (organization_id, str(user_id)))
        stats = cursor.fetchone()

        total = stats["total_assigned"] or 0
        completed = stats["completed_count"] or 0
        overdue = stats["overdue_count"] or 0
        rate = round((completed / total * 100), 1) if total > 0 else 0

        score = "Excellent" if rate >= 80 else ("Good" if rate >= 60 else "Needs Improvement")

        return {
            "productivity": {
                "total_assigned_tasks": total,
                "completed_tasks": completed,
                "overdue_tasks": overdue,
                "completion_rate_percentage": rate,
                "performance_score": score
            }
        }
    except Exception as e:
        return {"error": str(e)}
    finally:
        conn.close()


@mcp.tool()
def get_overdue_tasks(user_id: int, organization_id: int = 1, table_prefix: Optional[str] = None) -> dict:
    """Fetch urgent overdue tasks assigned to the user within their organization."""
    conn = get_db_connection()
    if not conn:
        return {"error": "Database connection failed."}

    try:
        t_tbl = get_table_name(conn, "tasks", table_prefix)
        cursor = conn.cursor(dictionary=True)
        cursor.execute(f"""
            SELECT id, title, priority, due_date, status
            FROM `{t_tbl}`
            WHERE organization_id = %s
              AND FIND_IN_SET(%s, assigned_to) > 0
              AND due_date IS NOT NULL
              AND due_date < CURDATE()
              AND COALESCE(status_id, 0) NOT IN (2, 3)
              AND LOWER(CAST(status AS CHAR)) NOT IN ('2', '3', 'completed', 'cancelled')
            ORDER BY due_date ASC
        """, (organization_id, str(user_id)))
        overdue_tasks = cursor.fetchall()
        for t in overdue_tasks:
            t["due_date"] = str(t["due_date"])
        return {"count": len(overdue_tasks), "overdue_tasks": overdue_tasks}
    except Exception as e:
        return {"error": str(e)}
    finally:
        conn.close()


# --- FASTAPI SERVER DEFINITION ---

app = FastAPI(title="TaskManager Python FastMCP Server")


class ToolCallRequest(BaseModel):
    tool_name: str
    args: Dict[str, Any]
    user: Dict[str, Any]


TOOL_MAP = {
    "get_user_tasks": get_user_tasks,
    "get_task_details": get_task_details,
    "create_new_task": create_new_task,
    "update_task_status": update_task_status,
    "update_task_details": update_task_details,
    "delete_task": delete_task,
    "reassign_task": reassign_task,
    "add_comment_to_task": add_comment_to_task,
    "get_team_members": get_team_members,
    "get_active_projects": get_active_projects,
    "create_new_project": create_new_project,
    "get_project_health_report": get_project_health_report,
    "get_delayed_projects": get_delayed_projects,
    "get_user_productivity_report": get_user_productivity_report,
    "get_overdue_tasks": get_overdue_tasks,
}


@app.get("/")
def root():
    return {"status": "online", "service": "Python FastMCP Task Tool Server"}


@app.get("/tools")
def list_tools():
    return {"tools": list(TOOL_MAP.keys())}


@app.get("/tools_schema")
def get_tools_schema():
    """Dynamically provide Gemini/Groq-compatible tool schemas to Node.js AI client"""
    return {
        "functionDeclarations": [
            {
                "name": "get_user_tasks",
                "description": "Fetch tasks matching Dashboard UI tabs. Use task_type='todo' for To Do tab, 'assigned_by_me' for Assigned tab, or 'all'.",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "status": {"type": "STRING", "description": "Filter by status: Pending, In Progress, Completed, Closed, or Overdue"},
                        "priority": {"type": "STRING", "description": "Filter by priority: Low, Medium, High, Critical"},
                        "task_type": {"type": "STRING", "description": "Filter by Dashboard tab: 'todo', 'assigned_by_me', or 'all'"},
                        "start_date": {"type": "STRING", "description": "Optional start date YYYY-MM-DD"},
                        "end_date": {"type": "STRING", "description": "Optional end date YYYY-MM-DD"},
                        "date_field": {"type": "STRING", "description": "Date field to filter: 'created_at', 'due_date', or 'either'"}
                    }
                }
            },
            {
                "name": "get_task_details",
                "description": "Fetch full details and description of a specific task by Task ID.",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "task_id": {"type": "NUMBER", "description": "ID of the task"}
                    },
                    "required": ["task_id"]
                }
            },
            {
                "name": "create_new_task",
                "description": "Create a new task in the database for one or multiple team members (or a group like 'all developers') and project inside the current organization.",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "title": {"type": "STRING", "description": "Title of the task"},
                        "description": {"type": "STRING", "description": "Detailed description of the task"},
                        "priority": {"type": "STRING", "description": "Priority: Low, Medium, High, Critical"},
                        "assigned_to_emails": {"type": "STRING", "description": "Comma-separated names/emails OR group phrase like 'all developers', 'all employees', or 'software'"},
                        "assigned_to_email": {"type": "STRING", "description": "Single email or exact name if only one assignee"},
                        "project_name": {"type": "STRING", "description": "Name of an active project in this organization"},
                        "due_date": {"type": "STRING", "description": "Due date YYYY-MM-DD"}
                    },
                    "required": ["title"]
                }
            },
            {
                "name": "update_task_status",
                "description": "Update the status of an existing task by Task ID.",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "task_id": {"type": "NUMBER", "description": "ID of the task"},
                        "status": {"type": "STRING", "description": "New status: Pending, In Progress, Completed, Closed"}
                    },
                    "required": ["task_id", "status"]
                }
            },
            {
                "name": "update_task_details",
                "description": "Update an existing task by Task ID (title, description, priority, due_date, project_name, or assignees via assigned_to_emails). Use this instead of creating a duplicate task.",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "task_id": {"type": "NUMBER", "description": "ID of the existing task to update"},
                        "title": {"type": "STRING", "description": "New title"},
                        "description": {"type": "STRING", "description": "New detailed description"},
                        "priority": {"type": "STRING", "description": "New priority: Low, Medium, High, Critical"},
                        "due_date": {"type": "STRING", "description": "New due date YYYY-MM-DD"},
                        "project_name": {"type": "STRING", "description": "Optional active project name"},
                        "assigned_to_emails": {"type": "STRING", "description": "Comma-separated member names/emails OR group phrase like 'all developers' to assign this task to"}
                    },
                    "required": ["task_id"]
                }
            },
            {
                "name": "delete_task",
                "description": "Permanently delete a task by Task ID.",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "task_id": {"type": "NUMBER", "description": "ID of the task to delete"}
                    },
                    "required": ["task_id"]
                }
            },
            {
                "name": "reassign_task",
                "description": "Assign or reassign an existing task to one or multiple team members (or a group like 'all developers') in the same organization.",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "task_id": {"type": "NUMBER", "description": "ID of the task"},
                        "assigned_to_emails": {"type": "STRING", "description": "Comma-separated names/emails OR group phrase like 'all developers'"},
                        "assigned_to_email": {"type": "STRING", "description": "Single email or name"}
                    },
                    "required": ["task_id"]
                }
            },
            {
                "name": "add_comment_to_task",
                "description": "Add a comment, update, or discussion note to a task by Task ID.",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "task_id": {"type": "NUMBER", "description": "ID of the task"},
                        "message": {"type": "STRING", "description": "Discussion message or update text"}
                    },
                    "required": ["task_id", "message"]
                }
            },
            {
                "name": "get_team_members",
                "description": "Fetch list of active team members, employees, and managers strictly inside the current organization.",
                "parameters": {"type": "OBJECT", "properties": {}}
            },
            {
                "name": "get_active_projects",
                "description": "Fetch list of active projects strictly inside the current organization.",
                "parameters": {"type": "OBJECT", "properties": {}}
            },
            {
                "name": "create_new_project",
                "description": "Create a new project inside the current organization (Admin only).",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "name": {"type": "STRING", "description": "Project name"},
                        "description": {"type": "STRING", "description": "Project description"},
                        "start_date": {"type": "STRING", "description": "Start date YYYY-MM-DD"},
                        "end_date": {"type": "STRING", "description": "End date YYYY-MM-DD"},
                        "manager_name_or_email": {"type": "STRING", "description": "Manager name or email in this organization"}
                    },
                    "required": ["name"]
                }
            },
            {
                "name": "get_project_health_report",
                "description": "Get completion percentage and progress health report for a project in this organization.",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "project_name": {"type": "STRING", "description": "Name of the project"}
                    },
                    "required": ["project_name"]
                }
            },
            {
                "name": "get_delayed_projects",
                "description": "Fetch active projects in this organization that have overdue tasks or passed deadlines.",
                "parameters": {"type": "OBJECT", "properties": {}}
            },
            {
                "name": "get_user_productivity_report",
                "description": "Generate a productivity performance report (completed tasks, overdue count, score).",
                "parameters": {"type": "OBJECT", "properties": {}}
            },
            {
                "name": "get_overdue_tasks",
                "description": "Fetch urgent overdue tasks assigned to or created for the user.",
                "parameters": {"type": "OBJECT", "properties": {}}
            }
        ]
    }


@app.post("/call_tool")
def execute_tool_endpoint(req: ToolCallRequest):
    tool_func = TOOL_MAP.get(req.tool_name)
    if not tool_func:
        raise HTTPException(status_code=404, detail=f"Tool '{req.tool_name}' not found.")

    args = dict(req.args or {})
    user = req.user or {}
    tbl_prefix = sanitize_prefix(user.get("table_prefix"))

    conn = get_db_connection()
    org_id = resolve_org_id(conn, user, tbl_prefix) if conn else int(user.get("organization_id") or 1)
    if conn:
        conn.close()

    # Enforce trusted server-side tenant & user identity and filter accepted params
    sig_params = set(inspect.signature(tool_func).parameters.keys())
    args = {k: v for k, v in args.items() if k in sig_params}
    if "user_id" in sig_params:
        args["user_id"] = int(user.get("id", 1))
    if "user_role" in sig_params:
        args["user_role"] = user.get("role", "user")
    if "organization_id" in sig_params:
        args["organization_id"] = org_id
    if "table_prefix" in sig_params:
        args["table_prefix"] = tbl_prefix

    try:
        result = tool_func(**args)
        return {"success": True, "result": result}
    except Exception as e:
        return {"success": False, "error": str(e)}


if __name__ == "__main__":
    import uvicorn
    port = int(os.getenv("MCP_PORT", 8001))
    uvicorn.run(app, host="0.0.0.0", port=port)
