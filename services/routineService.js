const { db, createTaskAtomic } = require('../database/init');
const activity = require('./activityService');
const notifications = require('./notificationService');

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
let isSyncing = false;

/**
 * Returns current IST (+05:30) date/time parts without server-timezone drift.
 */
function getIstNowParts(nowMs = Date.now()) {
    const ist = new Date(nowMs + IST_OFFSET_MS);
    const iso = ist.toISOString();
    return {
        ymd: iso.slice(0, 10),
        hms: iso.slice(11, 19),
        hm: iso.slice(11, 16),
        sqlDateTime: `${iso.slice(0, 10)} ${iso.slice(11, 19)}`
    };
}

/**
 * Formats a MySQL DATE / Date object to YYYY-MM-DD in IST.
 */
function toYMD(val) {
    if (!val) return null;
    if (val instanceof Date) {
        if (Number.isNaN(val.getTime())) return null;
        return new Date(val.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
    }
    const str = String(val).trim();
    return str.length >= 10 ? str.slice(0, 10) : null;
}

/**
 * Adds whole days to a YYYY-MM-DD string safely.
 */
function addDaysYMD(ymd, deltaDays) {
    const d = new Date(`${ymd}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return ymd;
    d.setUTCDate(d.getUTCDate() + deltaDays);
    return d.toISOString().slice(0, 10);
}

/**
 * Normalizes UI time values ('09:00', '09:00 AM', '18:30:00') to 24-hour 'HH:MM:SS'.
 */
function normalizeTimeToHMS(rawTime) {
    const raw = String(rawTime || '').trim();
    if (!raw) return '09:00:00';
    const match = raw.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i);
    if (!match) return '09:00:00';
    let hh = Number(match[1]);
    const mm = Number(match[2]);
    const ss = Number(match[3] || 0);
    const mer = (match[4] || '').toUpperCase();
    if (mer === 'PM' && hh < 12) hh += 12;
    if (mer === 'AM' && hh === 12) hh = 0;
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59 || ss < 0 || ss > 59) return '09:00:00';
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

/**
 * Formats '09:00:00' as '09:00 AM'.
 */
function formatDisplayTime(rawTime) {
    const hms = normalizeTimeToHMS(rawTime);
    const [hhRaw, mmRaw] = hms.split(':');
    let hh = Number(hhRaw);
    const mer = hh >= 12 ? 'PM' : 'AM';
    hh = hh % 12 || 12;
    return `${String(hh).padStart(2, '0')}:${mmRaw} ${mer}`;
}

/**
 * Formats 'YYYY-MM-DD' as '30 Dec 2026'.
 */
function formatShortDate(ymd) {
    if (!ymd) return '';
    const d = new Date(`${ymd}T12:00:00+05:30`);
    if (Number.isNaN(d.getTime())) return ymd;
    return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
}

/**
 * Formats MySQL DATETIME / Date to time string like '10:15 AM'.
 */
function formatShortIstTime(val) {
    if (!val) return '';
    const d = val instanceof Date ? val : new Date(String(val).includes('T') ? val : `${String(val).replace(' ', 'T')}+05:30`);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' });
}

/**
 * Formats seconds cleanly as HH:MM:SS.
 */
function formatDurationSeconds(secs) {
    const s = Math.max(0, Math.floor(Number(secs || 0)));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

/**
 * Generates inclusive YYYY-MM-DD list from startYMD to endYMD (capped at 366 days).
 */
function enumerateDatesInclusive(startYMD, endYMD, maxDays = 366) {
    const dates = [];
    if (!startYMD || !endYMD || startYMD > endYMD) return dates;
    let cur = startYMD;
    while (cur <= endYMD && dates.length < maxDays) {
        dates.push(cur);
        cur = addDaysYMD(cur, 1);
    }
    return dates;
}

/**
 * Computes net timer seconds for a user within a routine cycle window (after boundaryDateTime or on activeDateYMD).
 */
async function computeUserCycleNetSeconds(taskId, userId, activeDateYMD, lastResetAt = null) {
    let logs = [];
    if (lastResetAt) {
        logs = await db.prepare(
            'SELECT action, UNIX_TIMESTAMP(logged_at) AS logged_ts FROM task_time_logs WHERE task_id=? AND user_id=? AND logged_at >= ? ORDER BY id ASC'
        ).all(taskId, userId, lastResetAt);
    } else if (activeDateYMD) {
        logs = await db.prepare(
            'SELECT action, UNIX_TIMESTAMP(logged_at) AS logged_ts FROM task_time_logs WHERE task_id=? AND user_id=? AND DATE(logged_at) >= ? ORDER BY id ASC'
        ).all(taskId, userId, activeDateYMD);
    }
    if (!logs.length) return 0;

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
    if (logs[logs.length - 1].action === 'start' && lastStartAt !== null) {
        netSeconds += Math.max(0, Math.floor((Date.now() - lastStartAt) / 1000));
    }
    return netSeconds;
}

/**
 * Parses comma-separated assignee IDs from tasks.assigned_to merged with task_assignees rows.
 */
async function getTaskAssigneeIds(task) {
    const fromCsv = String(task.assigned_to || '').split(',').map(x => Number(x.trim())).filter(Boolean);
    const rows = await db.prepare('SELECT user_id FROM task_assignees WHERE task_id=?').all(task.id);
    const fromRows = rows.map(r => Number(r.user_id)).filter(Boolean);
    return [...new Set([...fromCsv, ...fromRows])];
}

async function stopDanglingRunningTimers(task, cutoffSqlDateTime) {
    try {
        const assignees = await getTaskAssigneeIds(task);
        for (const uid of assignees) {
            const lastLog = await db.prepare(
                'SELECT action FROM task_time_logs WHERE task_id=? AND user_id=? ORDER BY id DESC LIMIT 1'
            ).get(task.id, uid);
            if (lastLog && lastLog.action === 'start') {
                await db.prepare(
                    "INSERT INTO task_time_logs (task_id, user_id, action, logged_at, note) VALUES (?, ?, 'stop', ?, 'Auto-stopped on daily routine rollover')"
                ).run(task.id, uid, cutoffSqlDateTime);
            }
        }
    } catch (e) {}
}

/**
 * Marks overdue/past unresolved routine detail rows before activating a new cycle or closing an expired schedule.
 */
async function finalizePastRoutineRows(task, beforeDateInclusive, { exclusive = true } = {}) {
    const comparator = exclusive ? '<' : '<=';
    const openRows = await db.prepare(
        `SELECT id, user_id, routine_date FROM task_routine_details
         WHERE task_id=? AND routine_date ${comparator} ? AND status IN ('Scheduled', 'Pending', 'In Progress')`
    ).all(task.id, beforeDateInclusive);

    for (const row of openRows) {
        const rowDate = toYMD(row.routine_date);
        const spent = await computeUserCycleNetSeconds(task.id, row.user_id, rowDate, task.routine_last_reset_at);
        await db.prepare(
            "UPDATE task_routine_details SET status='Missed', time_spent_seconds=GREATEST(time_spent_seconds, ?), missed_at=NOW() WHERE id=?"
        ).run(spent, row.id);
    }
    return openRows.length;
}

/**
 * Inserts scheduled/pending daily detail rows for given assignees and date list idempotently.
 */
async function seedRoutineDetailRows({ taskId, orgId, assignees, dates, dailyHMS, todayYMD, nowHMS }) {
    for (const dYmd of dates) {
        const scheduledAt = `${dYmd} ${dailyHMS}`;
        let rowStatus = 'Scheduled';
        let activatedAt = null;
        let missedAt = null;

        if (dYmd < todayYMD) {
            rowStatus = 'Missed';
            missedAt = scheduledAt;
        } else if (dYmd === todayYMD && nowHMS >= dailyHMS) {
            rowStatus = 'Pending';
            activatedAt = scheduledAt;
        }

        for (const uid of assignees) {
            await db.prepare(`
                INSERT IGNORE INTO task_routine_details
                (task_id, organization_id, user_id, routine_date, scheduled_at, status, activated_at, missed_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            `).run(taskId, orgId, uid, dYmd, scheduledAt, rowStatus, activatedAt, missedAt);
        }
    }
}

/**
 * Creates a single routine task row and pre-generates all (days x assignees) schedule rows in task_routine_details.
 */
async function createRoutineTask({ body, user, orgId, projectId, assignees, priorityName, priorityId, estimatedHours }) {
    const startYMD = toYMD(body.start_date);
    const endYMD = toYMD(body.end_date);
    const dailyHMS = normalizeTimeToHMS(body.daily_time);
    const mandatory = body.mandatory ? 1 : 0;
    const dates = enumerateDatesInclusive(startYMD, endYMD, 366);
    if (!dates.length) {
        throw new Error('Timeline End Date must be on or after Start Date (max 366 days).');
    }

    const ist = getIstNowParts();
    const shouldActivateToday = startYMD <= ist.ymd && ist.ymd <= endYMD && ist.hms >= dailyHMS;
    const initialStatusName = 'Pending';
    const initialStatusId = shouldActivateToday ? 0 : 4;
    const activeDate = shouldActivateToday ? ist.ymd : null;
    const initialDueDate = shouldActivateToday ? ist.ymd : startYMD;
    const assignedToStr = assignees.join(',');
    const isSelfTask = assignees.length === 1 && Number(assignees[0]) === Number(user.id) ? 1 : 0;

    const created = await createTaskAtomic({
        organization_id: orgId,
        project_id: projectId,
        title: String(body.title || '').trim(),
        description: String(body.description || ''),
        priority: priorityName,
        priority_id: priorityId,
        status: initialStatusName,
        status_id: initialStatusId,
        due_date: initialDueDate,
        created_by: user.id,
        assigned_to: assignedToStr,
        estimated_hours: estimatedHours,
        is_self_task: isSelfTask,
        is_routine: 1,
        routine_start_date: startYMD,
        routine_end_date: endYMD,
        routine_daily_time: dailyHMS,
        routine_mandatory: mandatory,
        routine_status: 'active',
        routine_active_date: activeDate,
        routine_last_reset_at: shouldActivateToday ? ist.sqlDateTime : null
    });

    const taskId = created.id;
    for (const uid of assignees) {
        await db.prepare(
            'INSERT IGNORE INTO task_assignees(task_id, user_id, status, status_id) VALUES(?,?,?,?)'
        ).run(taskId, uid, initialStatusId, initialStatusId);
    }

    await seedRoutineDetailRows({
        taskId,
        orgId,
        assignees,
        dates,
        dailyHMS,
        todayYMD: ist.ymd,
        nowHMS: ist.hms
    });

    try {
        await activity.log(user.id, 'Daily Routine Created', `${body.title} (${startYMD} to ${endYMD})`);
    } catch (e) {}

    if (shouldActivateToday) {
        for (const uid of assignees) {
            if (Number(uid) !== Number(user.id)) {
                try {
                    await notifications.notifyOnce(
                        uid,
                        `🔁 Daily Routine (${formatShortDate(ist.ymd)}): '${body.title}' is now Pending.`,
                        `/tasks/${taskId}`,
                        user.id
                    );
                } catch (e) {}
            }
        }
    }

    return { taskId, shouldActivateToday, totalDetailRows: dates.length * assignees.length };
}

/**
 * Background IST scheduler: finalizes past incomplete days as Missed and resets active single-task routines to Pending at daily_time.
 */
async function syncDailyRoutines() {
    if (isSyncing) return { skipped: true };
    isSyncing = true;
    try {
        const ist = getIstNowParts();
        const activeRoutines = await db.prepare(
            "SELECT * FROM tasks WHERE is_routine=1 AND routine_status='active'"
        ).all();

        for (const task of activeRoutines) {
            try {
                const startYMD = toYMD(task.routine_start_date);
                const endYMD = toYMD(task.routine_end_date);
                if (!startYMD || !endYMD) continue;

                const dailyHMS = normalizeTimeToHMS(task.routine_daily_time);
                const currentActiveYMD = toYMD(task.routine_active_date);
                const assignees = await getTaskAssigneeIds(task);
                if (!assignees.length) continue;

                // Timeline has passed end_date (after final day's 24h cycle closes at next day's daily_time)
                if (ist.ymd > endYMD) {
                    const closeCheckCutoff = addDaysYMD(endYMD, 1);
                    if (ist.ymd > closeCheckCutoff || (ist.ymd === closeCheckCutoff && ist.hms >= dailyHMS)) {
                        await stopDanglingRunningTimers(task, ist.sqlDateTime);
                        await finalizePastRoutineRows(task, endYMD, { exclusive: false });
                        const finRes = await db.prepare(
                            "UPDATE tasks SET routine_status='stopped', updated_by=? WHERE id=? AND routine_status='active'"
                        ).run(task.created_by, task.id);
                        if (finRes.changes > 0) {
                            await db.prepare('INSERT INTO comments(task_id, user_id, message) VALUES(?,?,?)').run(
                                task.id,
                                task.created_by,
                                `🏁 **Routine Timeline Completed** (${formatShortDate(startYMD)} to ${formatShortDate(endYMD)}) — Daily resets ended.`
                            );
                        }
                    }
                    continue;
                }

                // Wait until start_date and daily_time arrive
                if (ist.ymd < startYMD || ist.hms < dailyHMS) {
                    continue;
                }

                // Already activated for today
                if (currentActiveYMD === ist.ymd) {
                    continue;
                }

                // Step 1: Stop any lingering timer from previous cycle and mark unresolved past days as Missed
                await stopDanglingRunningTimers(task, ist.sqlDateTime);
                await finalizePastRoutineRows(task, ist.ymd, { exclusive: true });

                // Step 2: Ensure today's detail rows exist for every current assignee
                await seedRoutineDetailRows({
                    taskId: task.id,
                    orgId: task.organization_id || 1,
                    assignees,
                    dates: [ist.ymd],
                    dailyHMS,
                    todayYMD: ist.ymd,
                    nowHMS: '00:00:00' // Seed as Scheduled first so conditional update acts as single-trigger lock
                });

                // Step 3: Atomically flip today's Scheduled rows -> Pending
                const flipRes = await db.prepare(
                    "UPDATE task_routine_details SET status='Pending', activated_at=? WHERE task_id=? AND routine_date=? AND status='Scheduled'"
                ).run(`${ist.ymd} ${dailyHMS}`, task.id, ist.ymd);

                if (flipRes.changes > 0 || currentActiveYMD !== ist.ymd) {
                    await db.prepare(`
                        UPDATE tasks
                        SET status='Pending', status_id=0, due_date=?, completed_at=NULL, started_at=NULL,
                            is_verified=0, verified_by=NULL, verified_at=NULL,
                            is_blocked=0, blocker_reason=NULL, blocked_by=NULL, blocked_at=NULL,
                            nudge_24h_sent=0, escalation_4h_sent=0,
                            routine_active_date=?, routine_last_reset_at=?, updated_by=?
                        WHERE id=?
                    `).run(ist.ymd, ist.ymd, ist.sqlDateTime, task.created_by, task.id);

                    for (const uid of assignees) {
                        await db.prepare(
                            'INSERT INTO task_assignees(task_id, user_id, status, status_id, completed_at) VALUES(?,?,0,0,NULL) ON DUPLICATE KEY UPDATE status=0, status_id=0, completed_at=NULL'
                        ).run(task.id, uid);
                    }

                    const notifMsg = `🔁 Daily Routine (${formatShortDate(ist.ymd)}): '${task.title}' is now Pending.`;
                    for (const uid of assignees) {
                        await notifications.notifyOnce(uid, notifMsg, `/tasks/${task.id}`, task.created_by);
                    }
                }
            } catch (taskErr) {
                console.error(`Routine sync error for task #${task.id}:`, taskErr.message);
            }
        }
        return { skipped: false };
    } catch (err) {
        console.error('syncDailyRoutines fatal error:', err.message);
        return { skipped: false, error: err.message };
    } finally {
        isSyncing = false;
    }
}

/**
 * Updates today's active row in task_routine_details when an assignee updates status or starts timer.
 */
async function syncAssigneeStatusChange({ task, userId, newStatusName }) {
    if (!task || !task.is_routine) return;
    const ist = getIstNowParts();
    const activeDate = toYMD(task.routine_active_date) || ist.ymd;
    const dailyHMS = normalizeTimeToHMS(task.routine_daily_time);
    const normStatus = String(newStatusName || '').trim().toLowerCase();

    let detailStatus = 'Pending';
    if (normStatus === 'in progress' || normStatus === '1') detailStatus = 'In Progress';
    else if (normStatus === 'completed' || normStatus === '2') detailStatus = 'Completed';
    else if (normStatus === 'cancelled' || normStatus === 'closed' || normStatus === '3') detailStatus = 'Cancelled';

    await db.prepare(`
        INSERT IGNORE INTO task_routine_details
        (task_id, organization_id, user_id, routine_date, scheduled_at, status, activated_at)
        VALUES (?, ?, ?, ?, ?, 'Pending', ?)
    `).run(task.id, task.organization_id || 1, userId, activeDate, `${activeDate} ${dailyHMS}`, ist.sqlDateTime);

    if (detailStatus === 'Completed') {
        const spent = await computeUserCycleNetSeconds(task.id, userId, activeDate, task.routine_last_reset_at);
        await db.prepare(
            "UPDATE task_routine_details SET status='Completed', completed_at=NOW(), time_spent_seconds=?, started_at=COALESCE(started_at, NOW()) WHERE task_id=? AND user_id=? AND routine_date=?"
        ).run(spent, task.id, userId, activeDate);
    } else if (detailStatus === 'In Progress') {
        await db.prepare(
            "UPDATE task_routine_details SET status='In Progress', started_at=COALESCE(started_at, NOW()), completed_at=NULL WHERE task_id=? AND user_id=? AND routine_date=?"
        ).run(task.id, userId, activeDate);
    } else if (detailStatus === 'Cancelled') {
        await db.prepare(
            "UPDATE task_routine_details SET status='Cancelled', completed_at=NULL WHERE task_id=? AND user_id=? AND routine_date=?"
        ).run(task.id, userId, activeDate);
    } else {
        await db.prepare(
            "UPDATE task_routine_details SET status='Pending', completed_at=NULL WHERE task_id=? AND user_id=? AND routine_date=?"
        ).run(task.id, userId, activeDate);
    }
}

/**
 * Keeps future Scheduled rows in task_routine_details synced when a routine task's assignees or schedule are edited.
 */
async function syncAssigneesOnEdit({ task, assignees, startDate, endDate, dailyTime, mandatory }) {
    if (!task || !task.is_routine) return;
    const ist = getIstNowParts();
    const startYMD = toYMD(startDate || task.routine_start_date);
    const endYMD = toYMD(endDate || task.routine_end_date);
    const dailyHMS = normalizeTimeToHMS(dailyTime || task.routine_daily_time);
    const cleanMandatory = mandatory !== undefined ? (mandatory ? 1 : 0) : (task.routine_mandatory ? 1 : 0);

    await db.prepare(
        'UPDATE tasks SET routine_start_date=?, routine_end_date=?, routine_daily_time=?, routine_mandatory=? WHERE id=?'
    ).run(startYMD, endYMD, dailyHMS, cleanMandatory, task.id);

    if (task.routine_status === 'stopped') return;

    // Delete unstarted future Scheduled rows outside new range or for removed assignees
    await db.prepare(
        "DELETE FROM task_routine_details WHERE task_id=? AND status='Scheduled' AND (routine_date < ? OR routine_date > ?)"
    ).run(task.id, startYMD, endYMD);

    if (assignees.length) {
        const placeholders = assignees.map(() => '?').join(',');
        await db.prepare(
            `DELETE FROM task_routine_details WHERE task_id=? AND status='Scheduled' AND user_id NOT IN (${placeholders})`
        ).run(task.id, ...assignees);

        const dates = enumerateDatesInclusive(startYMD, endYMD, 366).filter(d => d >= ist.ymd);
        await seedRoutineDetailRows({
            taskId: task.id,
            orgId: task.organization_id || 1,
            assignees,
            dates,
            dailyHMS,
            todayYMD: ist.ymd,
            nowHMS: ist.hms
        });
    }
}

/**
 * Syncs task_routine_details when an active routine task is forwarded/re-assigned to another colleague.
 */
async function syncAssigneesOnForward({ task, fromUserId, toUserId, markSenderCompleted }) {
    if (!task || !task.is_routine) return;
    const ist = getIstNowParts();
    const activeDate = toYMD(task.routine_active_date) || ist.ymd;
    const endYMD = toYMD(task.routine_end_date);
    const dailyHMS = normalizeTimeToHMS(task.routine_daily_time);

    if (markSenderCompleted && fromUserId) {
        await syncAssigneeStatusChange({ task, userId: fromUserId, newStatusName: 'Completed' });
    }

    if (task.routine_status === 'stopped' || !endYMD) return;

    // Add today's active Pending row (if active today) + future Scheduled rows for receiver
    if (toYMD(task.routine_active_date) === ist.ymd) {
        await db.prepare(`
            INSERT IGNORE INTO task_routine_details
            (task_id, organization_id, user_id, routine_date, scheduled_at, status, activated_at)
            VALUES (?, ?, ?, ?, ?, 'Pending', ?)
        `).run(task.id, task.organization_id || 1, toUserId, activeDate, `${activeDate} ${dailyHMS}`, ist.sqlDateTime);
    }

    const nextDay = addDaysYMD(ist.ymd, 1);
    const futureDates = enumerateDatesInclusive(nextDay, endYMD, 366);
    if (futureDates.length) {
        await seedRoutineDetailRows({
            taskId: task.id,
            orgId: task.organization_id || 1,
            assignees: [toUserId],
            dates: futureDates,
            dailyHMS,
            todayYMD: ist.ymd,
            nowHMS: ist.hms
        });
    }
}

/**
 * Toggles routine_status between 'active' and 'paused' for future schedules.
 */
async function togglePauseRoutine(task, actor) {
    if (!task || !task.is_routine || task.routine_status === 'stopped') {
        throw new Error('Stopped routines cannot be paused or resumed.');
    }
    const nextStatus = task.routine_status === 'paused' ? 'active' : 'paused';
    await db.prepare('UPDATE tasks SET routine_status=?, updated_by=? WHERE id=?').run(nextStatus, actor.id, task.id);

    const msg = nextStatus === 'paused'
        ? `⏸️ **Routine Paused** by ${actor.name} — Daily auto-resets paused until resumed.`
        : `▶️ **Routine Resumed** by ${actor.name} — Daily schedule active again.`;
    await db.prepare('INSERT INTO comments(task_id, user_id, message) VALUES(?,?,?)').run(task.id, actor.id, msg);
    try { await activity.log(actor.id, nextStatus === 'paused' ? 'Routine Paused' : 'Routine Resumed', task.title); } catch (e) {}
    return nextStatus;
}

/**
 * Permanently stops & cancels a routine while preserving the main task and full chat/log history.
 */
async function stopCancelRoutine(task, actor) {
    if (!task || !task.is_routine) return;
    if (task.routine_status === 'stopped') return;

    await db.prepare("UPDATE tasks SET routine_status='stopped', updated_by=? WHERE id=?").run(actor.id, task.id);
    await db.prepare("DELETE FROM task_routine_details WHERE task_id=? AND status='Scheduled'").run(task.id);

    const msg = `🛑 **Routine Stopped & Cancelled** by ${actor.name} — Future daily schedules removed; past history preserved.`;
    await db.prepare('INSERT INTO comments(task_id, user_id, message) VALUES(?,?,?)').run(task.id, actor.id, msg);
    try { await activity.log(actor.id, 'Routine Stopped', task.title); } catch (e) {}

    const assignees = await getTaskAssigneeIds(task);
    const targets = assignees.filter(uid => Number(uid) !== Number(actor.id));
    if (targets.length) {
        await notifications.notify(
            targets.join(','),
            `🛑 Routine Stopped: ${actor.name} stopped the daily routine schedule for '${task.title}'.`,
            `/tasks/${task.id}`,
            actor.id
        );
    }
}

/**
 * Merges real task comments + task_routine_details history events into one chronological chat timeline.
 * task_routine_details rows NEVER appear as a separate frontend table — only inside the task's chat feed.
 */
async function buildRoutineChatTimeline({ task, comments }) {
    const commentEvents = (comments || []).map(c => {
        const msgStr = String(c.message || '').trim();
        const isLifecycleSystem = msgStr.startsWith('⏸️ **Routine Paused**')
            || msgStr.startsWith('▶️ **Routine Resumed**')
            || msgStr.startsWith('🛑 **Routine Stopped & Cancelled**')
            || msgStr.startsWith('🔒 **Task Closed**');
        return {
            ...c,
            isSystemEvent: isLifecycleSystem,
            eventAtMs: c.created_at ? new Date(c.created_at).getTime() : 0
        };
    });

    if (!task || !task.is_routine) {
        return commentEvents;
    }

    const detailRows = await db.prepare(`
        SELECT d.*, u.name AS user_name
        FROM task_routine_details d
        JOIN users u ON u.id = d.user_id
        WHERE d.task_id = ? AND d.status <> 'Scheduled'
        ORDER BY d.routine_date ASC, d.id ASC
    `).all(task.id);

    const routineEvents = [];
    const groupedByDate = new Map();
    for (const r of detailRows) {
        const ymd = toYMD(r.routine_date);
        if (!ymd) continue;
        if (!groupedByDate.has(ymd)) groupedByDate.set(ymd, []);
        groupedByDate.get(ymd).push(r);
    }

    const toMs = (val, fallbackYmd) => {
        if (val instanceof Date && !Number.isNaN(val.getTime())) return val.getTime();
        if (val) {
            const s = String(val).trim().replace(' ', 'T');
            const ms = new Date(/([zZ]|[+-]\d{2}:?\d{2})$/.test(s) ? s : `${s}+05:30`).getTime();
            if (!Number.isNaN(ms)) return ms;
        }
        return new Date(`${fallbackYmd}T09:00:00+05:30`).getTime();
    };

    for (const [ymd, rows] of groupedByDate.entries()) {
        const dateLabel = formatShortDate(ymd);
        const firstScheduled = rows[0].activated_at || rows[0].scheduled_at;
        const scheduledTimeLabel = formatDisplayTime(task.routine_daily_time);
        const assigneeNames = rows.map(r => r.user_name).filter(Boolean).join(', ');

        routineEvents.push({
            id: `routine-open-${ymd}`,
            isSystemEvent: true,
            eventTone: 'open',
            message: `🔁 ${dateLabel} · ${scheduledTimeLabel} — Activated as Pending${assigneeNames ? ` (${assigneeNames})` : ''}`,
            created_at: firstScheduled,
            eventAtMs: toMs(firstScheduled, ymd)
        });

        for (const r of rows) {
            if (r.status === 'Completed' && r.completed_at) {
                const dur = Number(r.time_spent_seconds || 0) > 0 ? ` · ⏱ ${formatDurationSeconds(r.time_spent_seconds)}` : '';
                routineEvents.push({
                    id: `routine-done-${r.id}`,
                    isSystemEvent: true,
                    eventTone: 'completed',
                    message: `✅ ${dateLabel} · ${r.user_name} completed at ${formatShortIstTime(r.completed_at)}${dur}`,
                    created_at: r.completed_at,
                    eventAtMs: toMs(r.completed_at, ymd)
                });
            } else if (r.status === 'Missed') {
                const missedAt = r.missed_at || r.updated_at || r.scheduled_at;
                routineEvents.push({
                    id: `routine-missed-${r.id}`,
                    isSystemEvent: true,
                    eventTone: 'missed',
                    message: `❌ ${dateLabel} · ${r.user_name} — Missed`,
                    created_at: missedAt,
                    eventAtMs: toMs(missedAt, ymd)
                });
            } else if (r.status === 'In Progress') {
                const startedAt = r.started_at || r.updated_at || firstScheduled;
                routineEvents.push({
                    id: `routine-progress-${r.id}`,
                    isSystemEvent: true,
                    eventTone: 'progress',
                    message: `🔄 ${dateLabel} · ${r.user_name} started (${formatShortIstTime(startedAt)})`,
                    created_at: startedAt,
                    eventAtMs: toMs(startedAt, ymd)
                });
            } else if (r.status === 'Cancelled') {
                const closedAt = r.updated_at || firstScheduled;
                routineEvents.push({
                    id: `routine-closed-${r.id}`,
                    isSystemEvent: true,
                    eventTone: 'closed',
                    message: `🔒 ${dateLabel} · ${r.user_name} marked Closed`,
                    created_at: closedAt,
                    eventAtMs: toMs(closedAt, ymd)
                });
            }
        }
    }

    return [...commentEvents, ...routineEvents].sort((a, b) => a.eventAtMs - b.eventAtMs);
}

module.exports = {
    getIstNowParts,
    toYMD,
    normalizeTimeToHMS,
    formatDisplayTime,
    formatShortDate,
    computeUserCycleNetSeconds,
    createRoutineTask,
    syncDailyRoutines,
    syncAssigneeStatusChange,
    syncAssigneesOnEdit,
    syncAssigneesOnForward,
    togglePauseRoutine,
    stopCancelRoutine,
    buildRoutineChatTimeline
};
