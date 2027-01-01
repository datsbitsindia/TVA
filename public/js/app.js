
function formatShortName(nameStr) {
    if (!nameStr) return '';
    const str = String(nameStr).trim();
    if (!str) return '';
    return str.split(',').map(part => {
        const item = part.trim();
        if (!item || item.toLowerCase() === 'you') return item;
        const words = item.split(/\s+/).filter(Boolean);
        if (words.length <= 1) return item;
        return words[0] + ' ' + words[1].charAt(0);
    }).join(', ');
}
window.formatShortName = formatShortName;

window.resetTaskModal = function() {
    const modal = document.getElementById('task-modal');
    if (!modal) return;

    // 1. Reset Regular Task Form
    const singleForm = document.getElementById('single-task-form');
    if (singleForm) {
        singleForm.reset();
        const idInput = document.getElementById('task-id-input');
        if (idInput) idInput.value = '';
        const h = document.getElementById('task-form-heading');
        if (h) h.textContent = 'Assign employee task';

        // Clear all text/number/date inputs explicitly
        singleForm.querySelectorAll('input:not([type="hidden"]), textarea').forEach(input => {
            input.value = '';
        });

        // Reset project select to 'Self Task' if available, otherwise first option
        const projSelect = singleForm.querySelector('select[name="project_id"]');
        if (projSelect) {
            const selfOpt = Array.from(projSelect.options).find(o => o.text.trim() === 'Self Task');
            if (selfOpt) projSelect.value = selfOpt.value;
            else if (projSelect.options.length) projSelect.selectedIndex = 0;
        }

        // Reset priority to Medium
        const prioSelect = singleForm.querySelector('select[name="priority"]');
        if (prioSelect) prioSelect.value = 'Medium';

        // Clear CKEditor in singleForm
        singleForm.querySelectorAll('textarea.ck-editor-target').forEach(ta => {
            ta.value = '';
            if (ta._ckeditor) {
                try { ta._ckeditor.setData(''); } catch(e) {}
            }
        });

        // Clear dynamic assignee chips and custom member pickers
        const chipContainer = document.getElementById('single-task-assignee-chips');
        if (chipContainer) chipContainer.innerHTML = '';
        const assigneeSelect = singleForm.querySelector('.assignee-select-dropdown');
        if (assigneeSelect) assigneeSelect.value = '';
        singleForm.querySelectorAll('.tva-member-picker').forEach(p => {
            if (window.resetMemberPicker) window.resetMemberPicker(p);
        });
    }

    // 2. Reset Daily Routine Form
    const routineForm = modal.querySelector('form[action="/tasks/routine/save"]');
    if (routineForm) {
        routineForm.reset();
        routineForm.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]), textarea').forEach(input => {
            input.value = '';
        });
        routineForm.querySelectorAll('.tva-member-picker').forEach(p => {
            if (window.resetMemberPicker) window.resetMemberPicker(p);
        });
        const routineChipContainer = document.getElementById('routine-task-assignee-chips');
        if (routineChipContainer) routineChipContainer.innerHTML = '';
        const mandatoryCheckbox = routineForm.querySelector('input[name="mandatory"]');
        if (mandatoryCheckbox) mandatoryCheckbox.checked = true;
        const dailyTimeInput = routineForm.querySelector('input[name="daily_time"]');
        if (dailyTimeInput) dailyTimeInput.value = '09:00';
        const routinePriority = routineForm.querySelector('select[name="priority"]');
        if (routinePriority) routinePriority.value = 'High';

        // Clear CKEditor in routineForm
        routineForm.querySelectorAll('textarea.ck-editor-target').forEach(ta => {
            ta.value = '';
            if (ta._ckeditor) {
                try { ta._ckeditor.setData(''); } catch(e) {}
            }
        });
    }

    // 3. Reset active tab to Regular Task
    const tabs = modal.querySelectorAll('.modal-tab');
    if (tabs.length) {
        tabs.forEach(t => t.classList.remove('active'));
        modal.querySelectorAll('.modal-tab-content').forEach(c => c.classList.remove('active'));
        const firstTab = modal.querySelector('.modal-tab[data-tab="single-task-tab"]') || tabs[0];
        if (firstTab) {
            firstTab.classList.add('active');
            const targetContent = document.getElementById(firstTab.dataset.tab);
            if (targetContent) targetContent.classList.add('active');
        }
    }
};

document.addEventListener('click', (e) => {
    const openBtn = e.target.closest('[data-open]');
    if (openBtn) {
        const id = openBtn.dataset.open;
        const m = document.getElementById(id);
        if (m) {
            if (id === 'task-modal') {
                if (window.resetTaskModal) window.resetTaskModal();
            }
            if (id === 'employee-modal') {
                const f = document.getElementById('employee-form');
                if (f) {
                    f.reset();
                    const inp = f.elements['id'];
                    if (inp) inp.value = '';
                    const h = document.getElementById('employee-title');
                    if (h) h.textContent = 'Add Team Member';
                    const n = document.getElementById('pwd-note');
                    if (n) n.textContent = 'Required for new members';
                }
            }
            m.classList.add('open');
            m.classList.add('active');
            if (window.initAllCKEditors) setTimeout(window.initAllCKEditors, 100);
        }
    }

    const closeBtn = e.target.closest('[data-close]');
    if (closeBtn) {
        const modal = closeBtn.closest('.modal');
        if (modal) {
            modal.classList.remove('open');
            modal.classList.remove('active');
            if (modal.id === 'task-modal' && window.resetTaskModal) {
                window.resetTaskModal();
            }
        }
    }

    if (e.target.classList.contains('modal')) {
        e.target.classList.remove('open');
        e.target.classList.remove('active');
        if (e.target.id === 'task-modal' && window.resetTaskModal) {
            window.resetTaskModal();
        }
    }
});

// Close open modals on Escape key press
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' || e.key === 'Esc' || e.keyCode === 27) {
        document.querySelectorAll('.modal.open, .modal.active').forEach(modal => {
            modal.classList.remove('open');
            modal.classList.remove('active');
            if (modal.id === 'task-modal' && window.resetTaskModal) {
                window.resetTaskModal();
            }
        });
    }
});

function initMasterAutocomplete() {

    document.querySelectorAll('.autocomplete-master').forEach(input => {
        if (input.dataset.autocompleteInited) return;
        input.dataset.autocompleteInited = 'true';
        const type = input.dataset.type;
        const container = input.parentElement;
        let suggestionsBox = container.querySelector('.autocomplete-suggestions');
        if (!suggestionsBox) {
            suggestionsBox = document.createElement('div');
            suggestionsBox.className = 'autocomplete-suggestions';
            suggestionsBox.style.cssText = 'display:none; position:absolute; top:100%; left:0; right:0; background:#fff; border:1px solid #cbd5e1; border-radius:8px; max-height:180px; overflow-y:auto; z-index:1000; box-shadow:0 10px 15px -3px rgba(0,0,0,0.1);';
            container.appendChild(suggestionsBox);
        }

        const fetchAndShow = async () => {
            const val = input.value.trim();
            const endpoint = type === 'department' ? '/api/departments' : '/api/designations';
            try {
                const res = await fetch(`${endpoint}?q=${encodeURIComponent(val)}`);
                const items = await res.json();
                suggestionsBox.innerHTML = '';

                if (items && items.length) {
                    items.forEach(item => {
                        const div = document.createElement('div');
                        div.className = 'suggestion-item';
                        div.style.cssText = 'padding:8px 12px; cursor:pointer; font-size:13px; color:#1e293b; border-bottom:1px solid #f1f5f9; display:flex; justify-content:space-between; align-items:center;';
                        div.innerHTML = `<span><i class="fa-solid ${type==='department'?'fa-building':'fa-user-tag'}" style="color:#6366f1; margin-right:6px;"></i> <b>${item.name}</b></span> <small style="color:#94a3b8; font-size:11px;">Select</small>`;
                        div.onmousedown = (e) => {
                            e.preventDefault();
                            input.value = item.name;
                            suggestionsBox.style.display = 'none';
                        };
                        suggestionsBox.appendChild(div);
                    });
                } else if (val) {
                    const div = document.createElement('div');
                    div.className = 'suggestion-item new';
                    div.style.cssText = 'padding:8px 12px; cursor:pointer; font-size:13px; color:#4338ca; background:#f5f3ff; font-weight:600;';
                    div.innerHTML = `<i class="fa-solid fa-plus-circle"></i> Add "${val}" as new ${type}`;
                    div.onmousedown = (e) => {
                        e.preventDefault();
                        suggestionsBox.style.display = 'none';
                    };
                    suggestionsBox.appendChild(div);
                } else {
                    suggestionsBox.style.display = 'none';
                    return;
                }
                suggestionsBox.style.display = 'block';
            } catch(e) {}
        };

        input.addEventListener('focus', fetchAndShow);
        input.addEventListener('input', fetchAndShow);
        input.addEventListener('blur', () => {
            setTimeout(() => { suggestionsBox.style.display = 'none'; }, 200);
        });
    });
}
function buildAssigneeChipElement({ val, name, email, role, fieldName }) {
    let chipClass = 'assignee-chip';
    if (role === 'Manager') chipClass += ' chip-manager';
    if (role === 'Self') chipClass += ' chip-self';

    const chip = document.createElement('span');
    chip.className = chipClass;
    chip.setAttribute('data-assignee-id', String(val));

    const icon = document.createElement('i');
    icon.className = `fa-solid ${role === 'Manager' ? 'fa-user-tie' : 'fa-user'}`;
    chip.appendChild(icon);

    const textWrap = document.createElement('span');
    textWrap.className = 'tva-chip-text';

    const nameSpan = document.createElement('span');
    nameSpan.textContent = name;
    textWrap.appendChild(nameSpan);

    if (email) {
        const emailSmall = document.createElement('small');
        emailSmall.className = 'tva-chip-email';
        emailSmall.textContent = ` · ${email}`;
        textWrap.appendChild(emailSmall);
    }
    chip.appendChild(textWrap);

    const hiddenInput = document.createElement('input');
    hiddenInput.type = 'hidden';
    hiddenInput.name = fieldName || 'assigned_to';
    hiddenInput.value = String(val);
    chip.appendChild(hiddenInput);

    const removeBtn = document.createElement('span');
    removeBtn.className = 'chip-remove-btn';
    removeBtn.innerHTML = '&times;';
    removeBtn.setAttribute('onclick', 'removeAssigneeChip(this)');
    chip.appendChild(removeBtn);

    return chip;
}

window.addAssigneeChip = function(selectEl, containerId, inputName) {
    const val = selectEl.value;
    if (!val) return;
    const opt = selectEl.options[selectEl.selectedIndex];
    const name = opt.getAttribute('data-name') || opt.dataset.name || opt.text;
    const email = opt.getAttribute('data-email') || opt.dataset.email || '';
    const role = opt.getAttribute('data-role') || opt.dataset.role || '';
    const fieldName = inputName || 'assigned_to';

    const container = document.getElementById(containerId);
    if (!container) return;

    if (container.querySelector(`[data-assignee-id="${val}"], input[value="${val}"]`)) {
        selectEl.value = '';
        return;
    }

    container.appendChild(buildAssigneeChipElement({ val, name, email, role, fieldName }));
    selectEl.value = '';
};

window.removeAssigneeChip = function(btnEl) {
    const chip = btnEl.closest('.assignee-chip');
    if (!chip) return;
    const removedId = chip.getAttribute('data-assignee-id');
    const picker = chip.closest('.tva-member-picker');
    chip.remove();

    if (picker && removedId) {
        picker.querySelectorAll(`[data-picker-card][data-user-id="${CSS.escape(String(removedId))}"]`).forEach(card => {
            card.classList.remove('is-selected');
        });
    }
};

window.toggleMemberPicker = function(triggerBtn) {
    const picker = triggerBtn && triggerBtn.closest('.tva-member-picker');
    if (!picker) return;
    const willOpen = !picker.classList.contains('is-open');

    document.querySelectorAll('.tva-member-picker.is-open').forEach(openPicker => {
        if (openPicker !== picker) {
            openPicker.classList.remove('is-open');
            const trig = openPicker.querySelector('.tva-picker-trigger');
            if (trig) trig.setAttribute('aria-expanded', 'false');
        }
    });

    picker.classList.toggle('is-open', willOpen);
    triggerBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    triggerBtn.classList.remove('is-invalid');

    if (willOpen) {
        const searchInput = picker.querySelector('.tva-picker-search');
        if (searchInput && window.innerWidth > 640) {
            setTimeout(() => searchInput.focus(), 40);
        }
    }
};

window.filterMemberPicker = function(searchInput) {
    const picker = searchInput && searchInput.closest('.tva-member-picker');
    if (!picker) return;
    const query = String(searchInput.value || '').trim().toLowerCase();
    let visibleCount = 0;

    picker.querySelectorAll('.tva-picker-group').forEach(group => {
        let groupVisible = 0;
        group.querySelectorAll('[data-picker-card]').forEach(card => {
            const haystack = card.getAttribute('data-search') || '';
            const match = !query || haystack.includes(query);
            card.style.display = match ? '' : 'none';
            if (match) {
                groupVisible++;
                visibleCount++;
            }
        });
        group.style.display = groupVisible > 0 ? '' : 'none';
    });

    const emptyMsg = picker.querySelector('.tva-picker-empty');
    if (emptyMsg) emptyMsg.style.display = visibleCount === 0 ? 'block' : 'none';
};

window.selectMemberCard = function(cardEl) {
    const picker = cardEl && cardEl.closest('.tva-member-picker');
    if (!picker) return;

    const mode = picker.dataset.pickerMode || 'multi';
    const fieldName = picker.dataset.inputName || 'assigned_to';
    const val = cardEl.getAttribute('data-user-id');
    const name = cardEl.getAttribute('data-name') || cardEl.getAttribute('data-raw-name') || '';
    const rawName = cardEl.getAttribute('data-raw-name') || name;
    const designation = cardEl.getAttribute('data-designation') || '';
    const email = cardEl.getAttribute('data-email') || '';
    const role = cardEl.getAttribute('data-role') || '';

    if (mode === 'single') {
        const hiddenVal = picker.querySelector('[data-picker-value]');
        if (hiddenVal) hiddenVal.value = val;

        picker.querySelectorAll('[data-picker-card]').forEach(c => c.classList.remove('is-selected'));
        cardEl.classList.add('is-selected');

        const trig = picker.querySelector('.tva-picker-trigger');
        const labelEl = picker.querySelector('.tva-picker-trigger-label');
        if (labelEl) {
            labelEl.innerHTML = '';
            const strongName = document.createElement('strong');
            strongName.textContent = rawName;
            labelEl.appendChild(strongName);
            const metaText = document.createTextNode(
                `${designation ? ` (${designation})` : ''}${email ? ` • ${email}` : ''}`
            );
            labelEl.appendChild(metaText);
            labelEl.classList.add('has-value');
        }
        if (trig) {
            trig.classList.remove('is-invalid');
            trig.setAttribute('aria-expanded', 'false');
        }
        picker.classList.remove('is-open');
        return;
    }

    const chipsId = picker.dataset.chipsId;
    const container = chipsId ? document.getElementById(chipsId) : picker.querySelector('.assignees-chips-list');
    if (!container) return;

    const existingChip = container.querySelector(`[data-assignee-id="${CSS.escape(String(val))}"]`);
    if (existingChip) {
        existingChip.remove();
        cardEl.classList.remove('is-selected');
        return;
    }

    container.appendChild(buildAssigneeChipElement({ val, name, email, role, fieldName }));
    cardEl.classList.add('is-selected');
};

window.resetMemberPicker = function(picker) {
    if (!picker) return;
    picker.classList.remove('is-open');
    const trig = picker.querySelector('.tva-picker-trigger');
    if (trig) {
        trig.setAttribute('aria-expanded', 'false');
        trig.classList.remove('is-invalid');
    }

    const searchInput = picker.querySelector('.tva-picker-search');
    if (searchInput) {
        searchInput.value = '';
        window.filterMemberPicker(searchInput);
    }

    const mode = picker.dataset.pickerMode || 'multi';
    if (mode === 'single') {
        const hiddenVal = picker.querySelector('[data-picker-value]');
        if (hiddenVal) hiddenVal.value = '';
        const labelEl = picker.querySelector('.tva-picker-trigger-label');
        if (labelEl) {
            labelEl.textContent = picker.dataset.placeholder || 'Select Assignee...';
            labelEl.classList.remove('has-value');
        }
    } else {
        const chipsId = picker.dataset.chipsId;
        const container = chipsId ? document.getElementById(chipsId) : picker.querySelector('.assignees-chips-list');
        if (container) container.innerHTML = '';
    }

    picker.querySelectorAll('[data-picker-card]').forEach(c => c.classList.remove('is-selected'));
};

document.addEventListener('click', (e) => {
    if (!e.target.closest('.tva-member-picker')) {
        document.querySelectorAll('.tva-member-picker.is-open').forEach(p => {
            p.classList.remove('is-open');
            const trig = p.querySelector('.tva-picker-trigger');
            if (trig) trig.setAttribute('aria-expanded', 'false');
        });
    }
});

document.addEventListener('submit', (e) => {
    const form = e.target;
    if (!form || !form.querySelectorAll) return;
    const requiredPickers = form.querySelectorAll('.tva-member-picker[data-required="1"]');
    for (const picker of requiredPickers) {
        const mode = picker.dataset.pickerMode || 'multi';
        let hasSelection = false;
        if (mode === 'single') {
            const hiddenVal = picker.querySelector('[data-picker-value]');
            hasSelection = Boolean(hiddenVal && String(hiddenVal.value || '').trim());
        } else {
            hasSelection = picker.querySelectorAll('.assignees-chips-list input[type="hidden"]').length > 0;
        }
        if (!hasSelection) {
            e.preventDefault();
            const trig = picker.querySelector('.tva-picker-trigger');
            picker.classList.add('is-open');
            if (trig) {
                trig.classList.add('is-invalid');
                trig.setAttribute('aria-expanded', 'true');
                trig.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
            return;
        }
    }
});

document.addEventListener('DOMContentLoaded', initMasterAutocomplete);



function applyCompactFilter(bar){window.applyCompactFilter(bar);}
window.applyCompactFilter = function(bar) {
    if (!bar) bar = document.querySelector('.compact-filter');

    const queryInput = bar ? bar.querySelector('input[type="search"]') : null;
    let query = (queryInput?.value || '').trim().toLowerCase();
    const selects = bar ? [...bar.querySelectorAll('select')] : [];
    const activeKpi = (bar?.dataset?.activeKpi || window.currentKpiFilter || '').toLowerCase().trim();
    
    let projectFilter = '';
    let statusFilter = '';

    if (query === 'active' || query === 'inactive') {
        statusFilter = query;
        query = '';
    }

    selects.forEach(s => {
        const val = s.value.trim().toLowerCase();
        if (!val || val.startsWith('all ')) return;
        const firstOpt = (s.options[0]?.text || '').toLowerCase();
        if (firstOpt.includes('project') || firstOpt.includes('department')) {
            projectFilter = val;
        } else {
            statusFilter = val;
        }
    });

    let panel = bar ? bar.closest('.ui-panel, .content') || document : document;
    const cards = [...(panel.querySelectorAll('.entity-card, .activity-row') || [])];
    let visible = 0;

    cards.forEach(card => {
        const text = card.textContent.toLowerCase();
        const cardStatus = (card.dataset.status || '').toLowerCase();
        const isOverdue = card.dataset.overdue === 'true';
        const isForwarded = card.dataset.forwarded === 'true';
        const cardProject = (card.dataset.project || '').toLowerCase();
        const cardRole = (card.dataset.role || '').toLowerCase();
        const cardAction = (card.dataset.action || '').toLowerCase();

        const isTaskCard = card.classList.contains('task-card');
        const matchQuery = !query || text.includes(query);
        let matchStatus = true;

        const checkStatusMatch = (target) => {
            if (!target || isTaskCard) return true; // Server API already handles status filtering for task cards
            const targetLower = String(target).toLowerCase().trim();
            const targetClean = targetLower.replaceAll(' ', '-');
            const targetSpace = targetLower.replaceAll('-', ' ');
            const cardStatusLower = cardStatus.toLowerCase().trim();
            const cardStatusClean = cardStatusLower.replaceAll(' ', '-');
            const cardStatusSpace = cardStatusLower.replaceAll('-', ' ');

            if (targetClean === 'overdue' || targetLower === 'overdue') {
                return isOverdue || cardStatusLower === 'overdue';
            }
            if (targetClean.includes('forwarded') || targetLower.includes('forwarded')) {
                return isForwarded;
            }
            if (targetLower === 'pending') {
                return cardStatusLower === 'pending' || cardStatusLower === 'planned' || cardStatusLower === '0' || cardStatusLower === '4';
            }
            if (cardStatusLower) {
                return cardStatusLower === targetLower || 
                       cardStatusClean === targetClean || 
                       cardStatusLower === targetSpace || 
                       cardStatusSpace === targetLower ||
                       cardStatusLower.includes(targetLower) || 
                       cardStatusClean.includes(targetClean) || 
                       text.includes(targetLower) || 
                       text.includes(targetClean);
            }
            return cardRole === targetClean || cardAction === targetClean || text.includes(targetLower);
        };

        if (!isTaskCard) {
            if (activeKpi && activeKpi !== 'all') {
                matchStatus = checkStatusMatch(activeKpi);
            } else if (statusFilter) {
                matchStatus = checkStatusMatch(statusFilter);
            }
        }

        let matchProject = true;
        if (projectFilter && !isTaskCard) {
            if (cardProject) {
                matchProject = cardProject === projectFilter || cardProject.includes(projectFilter);
            } else if (cardAction || cardRole) {
                matchProject = cardAction === projectFilter || cardRole === projectFilter || text.includes(projectFilter);
            } else {
                matchProject = text.includes(projectFilter);
            }
        }

        const activeTabBtn = document.querySelector('.task-tab-btn.active');
        const activeTab = activeTabBtn ? activeTabBtn.getAttribute('data-task-tab') : 'all';
        const cardFilterGroup = card.getAttribute('data-filter-group') || '';

        let matchTab = true;
        if (activeTab === 'assigned-to-me') {
            matchTab = (cardFilterGroup === 'assigned-to-me' || cardFilterGroup === 'self');
        } else if (activeTab === 'assigned-by-me') {
            matchTab = (cardFilterGroup === 'assigned-by-me');
        }

        const isMatch = matchQuery && matchStatus && matchProject && matchTab;
        if (isMatch) {
            card.style.setProperty('display', '', '');
            card.removeAttribute('hidden');
            card.hidden = false;
            visible++;

            const statusPill = card.querySelector('.task-status-pill');
            if (statusPill) {
                statusPill.style.setProperty('display', '', '');
            }
        } else {
            card.style.setProperty('display', 'none', 'important');
            card.setAttribute('hidden', 'true');
            card.hidden = true;
        }

    });

    // Dynamic Reordering of Task Cards in DOM
    const listContainer = panel.querySelector('.entity-list');
    if (listContainer && cards.length > 0 && cards[0].classList.contains('task-card')) {
        const priorityRankMap = { 'critical': 1, 'high': 2, 'medium': 3, 'low': 4 };
        const getPriorityRank = (c) => {
            const p = String(c.dataset.priority || '').toLowerCase().trim();
            return priorityRankMap[p] || 5;
        };
        const getCompletedTime = (c) => Number(c.dataset.completedAt || 0);
        const getCreatedTime = (c) => Number(c.dataset.createdAt || 0);

        const isCompletedFilter = activeKpi.includes('completed') || statusFilter.includes('completed');

        cards.sort((a, b) => {
            if (isCompletedFilter) {
                // Completed tab: Sort by completed date & time DESC (latest completed task at top)
                const compA = getCompletedTime(a);
                const compB = getCompletedTime(b);
                if (compA !== compB) return compB - compA;
                return getCreatedTime(b) - getCreatedTime(a);
            } else {
                // Overdue, Pending, In Progress (or general): Priority (Critical -> High -> Medium -> Low)
                const pA = getPriorityRank(a);
                const pB = getPriorityRank(b);
                if (pA !== pB) return pA - pB;
                return getCreatedTime(b) - getCreatedTime(a);
            }
        });

        cards.forEach(card => listContainer.appendChild(card));
    }

    let empty = panel.querySelector('.filter-empty');
    if (!empty) {
        empty = document.createElement('p');
        empty.className = 'empty filter-empty';
        empty.textContent = 'No matching records found.';
        (panel.querySelector('.entity-list, .activity-timeline') || panel).appendChild(empty);
    }
    empty.style.display = (visible === 0) ? 'block' : 'none';
    empty.hidden = (visible !== 0);
};

document.addEventListener('input', event => {
    if (event.target.matches('.compact-filter input')) {
        const bar = event.target.closest('.compact-filter');
        if (bar) window.applyCompactFilter(bar);
    }
});

document.addEventListener('change', event => {
    if (event.target.matches('.compact-filter select')) {
        const bar = event.target.closest('.compact-filter');
        if (bar) window.applyCompactFilter(bar);
    }
});

document.addEventListener('click', event => {
    const btn = event.target.closest('.filter-confirm');
    if (btn) {
        const bar = btn.closest('.compact-filter');
        if (bar) window.applyCompactFilter(bar);
    }
});

document.addEventListener('keydown', event => {
    if (event.key === 'Enter' && event.target.matches('.compact-filter input')) {
        event.preventDefault();
        const bar = event.target.closest('.compact-filter');
        if (bar) window.applyCompactFilter(bar);
    }
});

document.querySelectorAll('.edit-employee').forEach(b=>b.onclick=()=>{const d=JSON.parse(b.dataset.employee),f=document.getElementById('employee-form');if(f){Object.keys(d).forEach(k=>{if(f.elements[k])f.elements[k].value=d[k]||''});const t=document.getElementById('employee-title');if(t)t.textContent='Edit Team Member';const n=document.getElementById('pwd-note');if(n)n.textContent='Leave empty to keep existing password';document.getElementById('employee-modal').classList.add('open')}});
document.querySelectorAll('.edit-manager').forEach(b=>b.onclick=()=>{const d=JSON.parse(b.dataset.manager),f=document.getElementById('manager-form');if(f){Object.keys(d).forEach(k=>{if(f.elements[k])f.elements[k].value=d[k]||''});const t=document.getElementById('manager-title');if(t)t.textContent='Edit Manager';const n=document.getElementById('pwd-note');if(n)n.textContent='Leave empty to keep existing password';document.getElementById('manager-modal').classList.add('open')}});


document.querySelectorAll('.entity-card').forEach(card=>{const link=card.querySelector('.entity-title a[href^="/tasks/"]');if(!link)return;card.dataset.cardLink=link.href;card.addEventListener('click',event=>{if(event.target.closest('a,button,input,select,form'))return;location.href=link.href})});

// PWA Service Worker Registration & Persistent Session Handling
let deferredInstallPrompt = null;
if ('serviceWorker' in navigator) {
    const registerSW = () => {
        navigator.serviceWorker.register('/sw.js', { scope: '/' })
            .then(reg => console.log('PWA Service Worker registered:', reg.scope))
            .catch(err => console.error('PWA Service Worker registration failed:', err));
    };
    if (document.readyState === 'complete' || document.readyState === 'interactive') {
        registerSW();
    } else {
        window.addEventListener('load', registerSW);
    }
}

// Session keep-alive heartbeat every 4 minutes while app is running
setInterval(() => {
    fetch('/notifications', { method: 'HEAD' }).catch(() => {});
}, 4 * 60 * 1000);

// Capture PWA install prompt
window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
});

// Install App button - show guide modal
document.addEventListener('click', (e) => {
    const trigger = e.target.closest('#pwa-install-btn, .pwa-install-trigger');
    if (!trigger) return;
    const modal = document.getElementById('pwa-guide-modal');
    if (modal) modal.classList.add('open');
});

window.closeMobilePwaBanner = function() {
    const banner = document.getElementById('mobile-pwa-banner');
    if (banner) banner.style.display = 'none';
};

// CKEditor Helper Initializer (Bold, Numbered List, Bulleted List only)
window.initCKEditor = function(elementOrSelector) {
    const el = typeof elementOrSelector === 'string' ? document.querySelector(elementOrSelector) : elementOrSelector;
    if (!el || el.dataset.ckeditorInitialized) return Promise.resolve(null);
    el.dataset.ckeditorInitialized = "true";

    if (typeof ClassicEditor === 'undefined') return Promise.resolve(null);

    return ClassicEditor
        .create(el, {
            toolbar: [ 'bold', 'italic', 'numberedList', 'bulletedList', 'insertTable' ],
            table: {
                contentToolbar: [ 'tableColumn', 'tableRow', 'mergeTableCells' ]
            }
        })
        .then(editor => {
            editor.model.document.on('change:data', () => {
                let data = editor.getData();
                if (data && /<a\b[^>]*>/i.test(data)) {
                    const cleanData = data.replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, '$1').replace(/<\/a>/gi, '').replace(/<a\b[^>]*>/gi, '');
                    if (cleanData !== data) {
                        editor.setData(cleanData);
                        data = cleanData;
                    }
                }
                el.value = data;
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
            });

            try {
                const clipboardPipeline = editor.plugins.get('ClipboardPipeline');
                if (clipboardPipeline) {
                    clipboardPipeline.on('inputTransformation', (evt, data) => {
                        if (data.dataTransfer) {
                            let html = data.dataTransfer.getData('text/html');
                            // If pasted content contains an Excel / HTML table, allow CKEditor native table pipeline to handle it cleanly!
                            if (html && (/<table\b/i.test(html) || /<tr\b/i.test(html) || /<td\b/i.test(html))) {
                                return;
                            }
                            html = html || data.dataTransfer.getData('text/plain');
                            if (html) {
                                let hasLink = /<a\b[^>]*>/i.test(html) || html.includes('mso-') || html.includes('<style');
                                html = html.replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, '$1');
                                html = html.replace(/<\/a>/gi, '').replace(/<a\b[^>]*>/gi, '');
                                html = html.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '');
                                html = html.replace(/\s+style\s*=\s*"[^"]*"/gi, '');
                                html = html.replace(/\s+style\s*=\s*'[^']*'/gi, '');
                                html = html.replace(/\s+class\s*=\s*"[^"]*"/gi, '');
                                html = html.replace(/\s+class\s*=\s*'[^']*'/gi, '');
                                html = html.replace(/<\/?[owm]:[^>]*>/gi, '');
                                html = html.replace(/<!--\[if[\s\S]*?\[endif\]-->/gi, '');
                                if (hasLink) {
                                    try {
                                        data.content = editor.data.parse(html);
                                    } catch(e) {}
                                }
                            }
                        }
                    }, { priority: 'high' });
                }
            } catch(e) {}

            const purgePoweredBy = () => {
                try {
                    const uiElem = editor.ui && editor.ui.view && editor.ui.view.element;
                    if (uiElem) {
                        uiElem.querySelectorAll('.ck-powered-by, .ck-powered-by-balloon, a[href*="ckeditor.com"]').forEach(p => p.remove());
                    }
                    if (el.parentNode) {
                        el.parentNode.querySelectorAll('.ck-powered-by, .ck-powered-by-balloon, a[href*="ckeditor.com"]').forEach(p => p.remove());
                    }
                } catch(e) {}
            };
            purgePoweredBy();
            setTimeout(purgePoweredBy, 50);
            setTimeout(purgePoweredBy, 300);

            el._ckeditor = editor;
            return editor;
        })
        .catch(err => {
            console.error('CKEditor initialization error:', err);
            return null;
        });
};

window.removeDescriptionHyperlinks = function() {
    document.querySelectorAll('.ck-powered-by, .ck-powered-by-balloon, a[href*="ckeditor.com"]').forEach(p => p.remove());

    const selectors = [
        '.ck-content a',
        '.description-content a',
        '.task-description-content a',
        '.task-desc-box a',
        '.entity-card a[href^="http"]',
        '.entity-card a[href^="https"]',
        '.task-card a[href^="http"]',
        '.task-card a[href^="https"]'
    ];
    document.querySelectorAll(selectors.join(', ')).forEach(link => {
        if (link.classList.contains('ck-powered-by')) {
            link.remove();
            return;
        }
        link.style.pointerEvents = 'none';
        link.style.cursor = 'text';
        link.style.textDecoration = 'none';
        link.style.color = 'inherit';
        link.removeAttribute('href');
        link.removeAttribute('target');
        link.onclick = function(e) { e.preventDefault(); e.stopPropagation(); return false; };
        
        const textNode = document.createTextNode(link.textContent || link.innerText);
        if (link.parentNode) {
            link.parentNode.replaceChild(textNode, link);
        }
    });
};

window.initAllCKEditors = function() {
    document.querySelectorAll('textarea.ck-editor-target').forEach(el => {
        window.initCKEditor(el);
    });
};

document.addEventListener('DOMContentLoaded', () => {
    window.initAllCKEditors();
    window.removeDescriptionHyperlinks();

    // Periodically remove any CKEditor powered-by badge if dynamically rendered
    setInterval(() => {
        document.querySelectorAll('.ck-powered-by, .ck-powered-by-balloon, a[href*="ckeditor.com"]').forEach(p => p.remove());
    }, 1000);
});

document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.tagName === 'TEXTAREA') {
        const textarea = e.target;
        const start = textarea.selectionStart;
        const text = textarea.value;
        const lineStart = text.lastIndexOf('\n', start - 1) + 1;
        const line = text.substring(lineStart, start);
        
        const match = line.match(/^(\s*[-•]\s*)/);
        if (match) {
            if (line.trim() === '-' || line.trim() === '•') {
                e.preventDefault();
                textarea.value = text.substring(0, lineStart) + text.substring(start);
                textarea.selectionStart = textarea.selectionEnd = lineStart;
                return;
            }
            e.preventDefault();
            const prefix = '\n' + match[1];
            const before = text.substring(0, start);
            const after = text.substring(start);
            textarea.value = before + prefix + after;
            textarea.selectionStart = textarea.selectionEnd = start + prefix.length;
        }
    }
});

// Universal KPI Card Click Filter & Active Highlight
window.filterByKpi = function(filterVal, event) {
    const bar = document.querySelector('.compact-filter');
    const searchInput = bar ? bar.querySelector('input[type="search"]') : null;
    const selects = bar ? bar.querySelectorAll('select') : [];
    
    // Clear existing highlight
    document.querySelectorAll('.metric-card').forEach(card => {
        card.classList.remove('active-kpi-filter');
    });

    let targetCard = null;
    if (event && event.currentTarget) {
        targetCard = event.currentTarget.closest('.metric-card');
    }

    const valStr = String(filterVal || '').toLowerCase().trim();
    window.currentKpiFilter = valStr;
    if (bar) bar.dataset.activeKpi = valStr;

    if (!valStr || valStr === 'all') {
        if (searchInput) searchInput.value = '';
        selects.forEach(s => {
            const firstOpt = (s.options[0]?.text || '').toLowerCase();
            if (!firstOpt.includes('project')) {
                s.selectedIndex = 0;
            }
        });
        if (!targetCard) {
            targetCard = document.querySelector('.metric-card[onclick*="all"], .metric-card[title*="all"]');
        }
    } else {
        let matched = false;
        const cleanValStr = valStr.replaceAll(' ', '-');
        const spaceValStr = valStr.replaceAll('-', ' ');
        selects.forEach(s => {
            const firstOpt = (s.options[0]?.text || '').toLowerCase();
            if (firstOpt.includes('project')) return;
            [...s.options].forEach((opt, idx) => {
                const optText = opt.text.toLowerCase().trim();
                const optVal = opt.value.toLowerCase().trim();
                const optClean = optText.replaceAll(' ', '-');
                if (optText === valStr || optVal === valStr || 
                    optText === cleanValStr || optVal === cleanValStr ||
                    optText === spaceValStr || optVal === spaceValStr ||
                    optClean === cleanValStr ||
                    optText.includes(valStr) || valStr.includes(optText)) {
                    s.selectedIndex = idx;
                    matched = true;
                }
            });
        });

        if (!targetCard) {
            document.querySelectorAll('.metric-card').forEach(card => {
                const onclickAttr = (card.getAttribute('onclick') || '').toLowerCase();
                const hrefAttr = (card.getAttribute('href') || '').toLowerCase();
                const textContent = card.textContent.toLowerCase();
                if (onclickAttr.includes(valStr) || onclickAttr.includes(cleanValStr) || hrefAttr.includes(valStr) || hrefAttr.includes(cleanValStr) || textContent.includes(valStr)) {
                    targetCard = card;
                }
            });
        }
    }

    if (targetCard) {
        targetCard.classList.add('active-kpi-filter');
    }

    if (typeof window.fetchNextTaskBatch === 'function') {
        window.fetchNextTaskBatch(true);
    } else if (bar) {
        applyCompactFilter(bar);
    } else {
        const cards = document.querySelectorAll('.entity-card, .activity-row');
        cards.forEach(card => {
            if (!valStr || valStr === 'all') {
                card.style.setProperty('display', '', '');
                card.removeAttribute('hidden');
                card.hidden = false;
            } else {
                const cardStatus = (card.dataset.status || '').toLowerCase();
                const cardText = card.textContent.toLowerCase();
                const cleanVal = valStr.replaceAll(' ', '-');
                const spaceVal = valStr.replaceAll('-', ' ');
                const cardClean = cardStatus.replaceAll(' ', '-');
                const isMatch = cardStatus === valStr || cardStatus === cleanVal || cardStatus === spaceVal || cardClean === cleanVal || cardStatus.includes(cleanVal) || cardStatus.includes(valStr) || cardText.includes(valStr);
                if (isMatch) {
                    card.style.setProperty('display', '', '');
                    card.removeAttribute('hidden');
                    card.hidden = false;
                } else {
                    card.style.setProperty('display', 'none', 'important');
                    card.setAttribute('hidden', 'true');
                    card.hidden = true;
                }
            }
        });
    }
};

// Delegate KPI card click events globally
document.addEventListener('click', event => {
    const card = event.target.closest('.metric-card');
    if (!card) return;
    
    // If card has onclick with filterByKpi, pass event
    const onclickAttr = card.getAttribute('onclick') || '';
    if (onclickAttr.includes('filterByKpi')) return; // already handled inline
    
    // Highlight clicked card
    document.querySelectorAll('.metric-card').forEach(c => c.classList.remove('active-kpi-filter'));
    card.classList.add('active-kpi-filter');
});

document.addEventListener('DOMContentLoaded', () => {
    const params = new URLSearchParams(window.location.search);
    const statusParam = params.get('status');
    if (window.location.pathname === '/tasks' || window.location.pathname === '/tasks/') {
        if (statusParam) {
            window.filterByKpi(statusParam);
        } else {
            window.currentKpiFilter = 'pending';
            const pendingCard = document.querySelector('.metric-card[onclick*="Pending"], .metric-card[onclick*="pending"]');
            if (pendingCard) {
                document.querySelectorAll('.metric-card').forEach(c => c.classList.remove('active-kpi-filter'));
                pendingCard.classList.add('active-kpi-filter');
            }
        }
    } else if (statusParam) {
        window.filterByKpi(statusParam);
    } else {
        const defaultCard = document.querySelector('.metric-card[onclick*="all"], .metric-card[title*="all"]');
        if (defaultCard && document.querySelector('.compact-filter')) {
            defaultCard.classList.add('active-kpi-filter');
        }
    }
});

// Multi-Assignee Chip Selection Helpers
window.removeAssigneeChip = function(btnEl) {
    const chip = btnEl.closest('.assignee-chip');
    if (chip) chip.remove();
};

// Global Custom Confirmation Modal Helper
window.showConfirmDialog = function(options = {}) {
    return new Promise((resolve) => {
        const modal = document.getElementById('global-confirm-modal');
        if (!modal) {
            resolve(window.confirm ? window.confirm(options.message || 'Are you sure?') : true);
            return;
        }

        const titleEl = document.getElementById('confirm-modal-title');
        const msgEl = document.getElementById('confirm-modal-message');
        const okBtn = document.getElementById('confirm-modal-ok-btn');
        const cancelBtn = document.getElementById('confirm-modal-cancel-btn');
        const iconDiv = document.getElementById('confirm-modal-icon');
        const iconI = document.getElementById('confirm-modal-icon-i');

        if (titleEl) titleEl.textContent = options.title || 'Confirm Action';
        if (msgEl) msgEl.textContent = options.message || 'Are you sure you want to proceed?';

        if (okBtn) {
            okBtn.textContent = options.confirmText || (options.danger !== false ? 'Yes, Delete' : 'Confirm');
            if (options.danger !== false) {
                okBtn.className = 'btn btn-confirm-danger';
            } else {
                okBtn.className = 'btn primary';
            }
        }

        if (cancelBtn) {
            cancelBtn.textContent = options.cancelText || 'Cancel';
        }

        if (iconDiv && iconI) {
            if (options.danger !== false) {
                iconDiv.className = 'confirm-modal-icon danger';
                iconI.className = 'fa-solid fa-trash-can';
            } else {
                iconDiv.className = 'confirm-modal-icon warning';
                iconI.className = 'fa-solid fa-triangle-exclamation';
            }
        }

        modal.classList.add('open');
        modal.classList.add('active');

        function cleanup(result) {
            modal.classList.remove('open');
            modal.classList.remove('active');
            if (okBtn) okBtn.removeEventListener('click', onOk);
            if (cancelBtn) cancelBtn.removeEventListener('click', onCancel);
            const closeBtn = modal.querySelector('.modal-close');
            if (closeBtn) closeBtn.removeEventListener('click', onCancel);
            document.removeEventListener('keydown', onKey);
            resolve(result);
        }

        function onOk(e) {
            e.preventDefault();
            cleanup(true);
        }

        function onCancel(e) {
            e.preventDefault();
            cleanup(false);
        }

        function onKey(e) {
            if (e.key === 'Escape') {
                cleanup(false);
            }
        }

        if (okBtn) okBtn.addEventListener('click', onOk);
        if (cancelBtn) cancelBtn.addEventListener('click', onCancel);
        const closeBtn = modal.querySelector('.modal-close');
        if (closeBtn) closeBtn.addEventListener('click', onCancel);
        document.addEventListener('keydown', onKey);
    });
};

// Global Custom Alert Modal Helper
window.showAlertDialog = function(options = {}) {
    return new Promise((resolve) => {
        const modal = document.getElementById('global-confirm-modal');
        if (!modal) {
            alert(options.message || 'Alert');
            resolve();
            return;
        }

        const titleEl = document.getElementById('confirm-modal-title');
        const msgEl = document.getElementById('confirm-modal-message');
        const okBtn = document.getElementById('confirm-modal-ok-btn');
        const cancelBtn = document.getElementById('confirm-modal-cancel-btn');
        const iconDiv = document.getElementById('confirm-modal-icon');
        const iconI = document.getElementById('confirm-modal-icon-i');

        if (titleEl) titleEl.textContent = options.title || 'Validation Error';
        if (msgEl) msgEl.textContent = options.message || 'An error occurred.';

        if (okBtn) {
            okBtn.textContent = options.confirmText || 'OK';
            okBtn.className = 'btn primary';
        }

        if (cancelBtn) {
            cancelBtn.style.display = 'none';
        }

        if (iconDiv && iconI) {
            iconDiv.className = 'confirm-modal-icon warning';
            iconI.className = 'fa-solid fa-triangle-exclamation';
        }

        modal.classList.add('open');
        modal.classList.add('active');

        function cleanup() {
            modal.classList.remove('open');
            modal.classList.remove('active');
            if (cancelBtn) cancelBtn.style.display = '';
            if (okBtn) okBtn.removeEventListener('click', onOk);
            const closeBtn = modal.querySelector('.modal-close');
            if (closeBtn) closeBtn.removeEventListener('click', onCancel);
            document.removeEventListener('keydown', onKey);
            resolve();
        }

        function onOk(e) {
            e.preventDefault();
            cleanup();
        }

        function onCancel(e) {
            e.preventDefault();
            cleanup();
        }

        function onKey(e) {
            if (e.key === 'Escape' || e.key === 'Enter') {
                cleanup();
            }
        }

        if (okBtn) okBtn.addEventListener('click', onOk);
        const closeBtn = modal.querySelector('.modal-close');
        if (closeBtn) closeBtn.addEventListener('click', onCancel);
        document.addEventListener('keydown', onKey);
    });
};


// Global Form Submit Interceptor to show custom in-app confirmation modal instead of browser alert/confirm
document.addEventListener('submit', async function(e) {
    const form = e.target;
    if (form.dataset.confirmed === 'true') return;

    let confirmMsg = form.dataset.confirm;
    if (!confirmMsg && form.getAttribute('onsubmit')) {
        const match = form.getAttribute('onsubmit').match(/confirm\(['"](.*?)['"]\)/);
        if (match && match[1]) {
            confirmMsg = match[1];
        }
    }

    if (confirmMsg) {
        e.preventDefault();
        e.stopPropagation();

        const isDelete = form.action.includes('delete') || form.classList.contains('delete-form') || confirmMsg.toLowerCase().includes('delete');

        const confirmed = await window.showConfirmDialog({
            title: isDelete ? 'Confirm Action' : 'Please Confirm',
            message: confirmMsg,
            confirmText: isDelete ? 'Yes, Delete' : 'Confirm',
            danger: isDelete
        });

        if (confirmed) {
            form.dataset.confirmed = 'true';
            if (form.requestSubmit) {
                form.requestSubmit();
            } else {
                form.submit();
            }
        }
    }
}, true);

// Real-Time Background Live Sync Engine
(function initLiveSync() {
    let lastTaskId = 0;
    let lastNotifId = 0;
    let activeTaskId = 0;
    let lastCommentId = 0;
    let isInitialSync = true;

    // Register Android FCM token cleanly from authenticated WebView session
    (function syncAndroidFcmToken(attempt) {
        if (!window.currentUserId || !window.AndroidNotifier || typeof window.AndroidNotifier.getFcmToken !== 'function') return;
        try {
            const token = window.AndroidNotifier.getFcmToken();
            if (token && token.trim()) {
                fetch('/api/fcm/register', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
                    body: JSON.stringify({ token: token.trim(), platform: 'android' })
                }).catch(() => {});
            } else if (attempt < 3) {
                setTimeout(() => syncAndroidFcmToken(attempt + 1), 2500);
            }
        } catch (e) {}
    })(0);

    // Request browser notification permission politely on first click when outside TVA Desktop WebView2
    if (!window.chrome || !window.chrome.webview) {
        if ('Notification' in window && Notification.permission === 'default') {
            document.addEventListener('click', () => {
                try {
                    if (Notification.permission === 'default') {
                        Notification.requestPermission().catch(() => {});
                    }
                } catch (e) {}
            }, { once: true });
        }
    }

    const taskMatch = window.location.pathname.match(/\/tasks\/(\d+)/);
    if (taskMatch && taskMatch[1]) {
        activeTaskId = Number(taskMatch[1]);
        const commentBubbles = document.querySelectorAll('.chat-bubble[data-comment-id]');
        commentBubbles.forEach(b => {
            const cid = Number(b.dataset.commentId);
            if (cid > lastCommentId) lastCommentId = cid;
        });
    }

    // Track highest existing task ID on the current page
    const existingCards = document.querySelectorAll('.entity-card.task-card');
    existingCards.forEach(card => {
        const link = card.querySelector('a[href^="/tasks/"]');
        if (link) {
            const match = link.href.match(/\/tasks\/(\d+)/);
            if (match && match[1]) {
                const tid = Number(match[1]);
                if (tid > lastTaskId) lastTaskId = tid;
            }
        }
    });

    async function pollUpdates() {
        try {
            const res = await fetch(`/api/live-check?last_task_id=${lastTaskId}&last_notif_id=${lastNotifId}&active_task_id=${activeTaskId}&last_comment_id=${lastCommentId}&initialized=${isInitialSync ? '0' : '1'}`, {
                headers: { 'X-Requested-With': 'XMLHttpRequest' }
            });
            if (!res.ok) return;
            const data = await res.json();
            if (!data.success) return;

            // ─── Initial baseline sync: set IDs and return, never mutate DOM ───
            if (isInitialSync) {
                isInitialSync = false;
                lastTaskId = data.maxTaskId || lastTaskId;
                lastNotifId = data.maxNotifId || lastNotifId;
                if (window.AndroidNotifier && typeof window.AndroidNotifier.syncLastNotifId === 'function' && lastNotifId > 0) {
                    try { window.AndroidNotifier.syncLastNotifId(Number(lastNotifId)); } catch (e) {}
                }
                return;
            }

            // 1. Update Notification Bell Badge (Desktop & Mobile)
            const badges = document.querySelectorAll('a[href="/notifications"] .badge');
            badges.forEach(badge => {
                if (data.unreadCount > 0) {
                    badge.textContent = data.unreadCount;
                    badge.style.display = 'inline-block';
                } else {
                    badge.style.display = 'none';
                    badge.textContent = '';
                }
            });

            // 2. Task Detail Status Live Update
            if (data.activeTaskData) {
                const overallChip = document.querySelector('.task-info-grid .status-chip');
                const rawNewStatus = String(data.activeTaskData.status || '').trim();
                const newStatusStr = ['cancelled', 'closed', '3'].includes(rawNewStatus.toLowerCase()) ? 'Closed' : rawNewStatus;
                if (overallChip && newStatusStr) {
                    if (overallChip.textContent.trim() !== newStatusStr) {
                        overallChip.textContent = newStatusStr;
                        overallChip.className = 'status-chip ' + newStatusStr.toLowerCase().replaceAll(' ', '-');
                    }
                }

                if (data.activeTaskData.assignees && data.activeTaskData.assignees.length) {
                    data.activeTaskData.assignees.forEach(a => {
                        // Only update OTHER users' status chips, skip current user's own chip
                        if (Number(a.user_id) === Number(window.currentUserId || 0)) return;
                        const assigneeChip = document.querySelector(`.assignee-chip-user-${a.user_id}`);
                        const aStatusDisplay = ['cancelled', 'closed', '3'].includes(String(a.status || '').trim().toLowerCase()) ? 'Closed' : a.status;
                        if (assigneeChip && aStatusDisplay) {
                            if (assigneeChip.textContent.trim() !== aStatusDisplay) {
                                assigneeChip.textContent = aStatusDisplay;
                                assigneeChip.className = `status-chip assignee-chip-user-${a.user_id} ` + aStatusDisplay.toLowerCase().replaceAll(' ', '-');
                            }
                        }
                    });
                }
            }

            // 3. Task Detail Discussion Comments Live Append
            if (data.newComments && data.newComments.length > 0) {
                const chatBox = document.getElementById('chat-messages-box');
                if (chatBox) {
                    data.newComments.forEach(c => {
                        if (chatBox.querySelector(`[data-comment-id="${c.id}"]`)) return;

                        const isOutgoing = Number(c.user_id) === Number(window.currentUserId || 0);
                        const bubble = document.createElement('div');
                        bubble.className = `chat-bubble ${isOutgoing ? 'outgoing' : 'incoming'}`;
                        bubble.dataset.commentId = c.id;

                        let dateStr = String(c.created_at || '').trim();
                        if (dateStr && !dateStr.includes('T') && dateStr.includes(' ')) dateStr = dateStr.replace(' ', 'T');
                        const d = new Date(dateStr);
                        const timeStr = isNaN(d.getTime()) ? c.created_at : d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });

                        bubble.innerHTML = `
                            ${!isOutgoing ? `<span class="sender-name">${c.name}</span>` : ''}
                            <p class="message-text">${c.message}</p>
                            <div class="message-meta">
                                <time>${timeStr}</time>
                                ${isOutgoing ? '<i class="fa-solid fa-check-double read-receipt"></i>' : ''}
                            </div>
                        `;

                        chatBox.appendChild(bubble);
                        if (c.id > lastCommentId) lastCommentId = c.id;
                    });

                    const emptyChat = chatBox.querySelector('.empty-chat');
                    if (emptyChat) emptyChat.style.display = 'none';

                    const badgeCount = document.querySelector('.whatsapp-chat-panel .badge-count');
                    if (badgeCount) {
                        const total = chatBox.querySelectorAll('.chat-bubble').length;
                        badgeCount.textContent = `${total} updates`;
                    }

                    chatBox.scrollTop = chatBox.scrollHeight;
                }
            }

            // ─── Removed old isInitialSync block from here (moved to top) ───

            // 4. Process New Notifications & Dispatch Desktop Notifications
            if (data.newNotifications && data.newNotifications.length > 0) {
                const prevNotifId = lastNotifId;
                lastNotifId = data.maxNotifId;

                const freshNotifs = data.newNotifications
                    .filter(n => Number(n.id) > prevNotifId)
                    .sort((a, b) => Number(a.id) - Number(b.id));

                // Avoid flooding if many accumulated while disconnected; send latest 3
                const toDispatch = freshNotifs.slice(-3);
                toDispatch.forEach(n => {
                    const cleanMsg = String(n.message || '').trim();
                    if (!cleanMsg) return;

                    // 0. Native TVA Android App (WebView bridge -> Android System Notification)
                    if (window.AndroidNotifier && typeof window.AndroidNotifier.showNotification === 'function') {
                        try {
                            window.AndroidNotifier.showNotification(
                                Number(n.id) || Date.now(),
                                'TVA',
                                cleanMsg,
                                n.link || '/notifications'
                            );
                            return;
                        } catch (err) {}
                    }

                    // 1. Native TVA Desktop App (WebView2 bridge -> Windows Tray/Toast)
                    if (window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === 'function') {
                        try {
                            window.chrome.webview.postMessage(JSON.stringify({
                                type: 'tva-notification',
                                id: n.id,
                                title: 'TVA Desktop',
                                message: cleanMsg,
                                link: n.link || '/notifications'
                            }));
                            return;
                        } catch (err) {}
                    }

                    // 2. Standard Desktop Browser fallback (Chrome / Edge)
                    if ('Notification' in window && Notification.permission === 'granted') {
                        try {
                            const desktopNotif = new Notification('TVA Desktop', {
                                body: cleanMsg,
                                icon: '/icons/tva-logo.png',
                                tag: 'tva-notif-' + n.id
                            });
                            desktopNotif.onclick = function() {
                                try { window.focus(); } catch (e) {}
                                if (n.link) window.location.href = n.link;
                                desktopNotif.close();
                            };
                        } catch (err) {}
                    }
                });
            }

            // 5. Process New Tasks (Auto-Prepend Task Card if on /tasks)
            if (data.newTasks && data.newTasks.length > 0) {
                const listContainer = document.querySelector('.entity-list');
                if (listContainer) {
                    data.newTasks.slice().reverse().forEach(t => {
                        if (document.querySelector(`.task-card-item-${t.id}`)) return;

                        const article = document.createElement('article');
                        article.className = `entity-card task-card task-card-item-${t.id} ${t.is_overdue ? 'overdue-card' : ''}`;
                        article.dataset.status = String(t.status || 'pending').toLowerCase().replaceAll(' ', '-');
                        article.dataset.overdue = t.is_overdue ? 'true' : 'false';
                        article.dataset.forwarded = t.is_forwarded ? 'true' : 'false';
                        article.dataset.project = (t.project_name || '').toLowerCase();
                        article.dataset.filterGroup = t.filterGroup;
                        article.dataset.priority = String(t.priority || 'medium').toLowerCase();
                        article.dataset.completedAt = t.completed_at ? new Date(t.completed_at).getTime() : 0;
                        article.dataset.createdAt = t.created_at ? new Date(t.created_at).getTime() : 0;
                        const assignedIds = String(t.assigned_to || '').split(',').map(x => Number(x.trim()));
                        const isPureSelf = t.is_self_task || String(t.project_name || '').toLowerCase() === 'self task' || (Number(t.created_by) === myUserId && assignedIds.length === 1 && assignedIds[0] === myUserId);
                        const hasProject = t.project_name && !['no project', 'self task', 'none', ''].includes(String(t.project_name).toLowerCase().trim()) && !isPureSelf && !t.is_self_task;

                        article.dataset.id = t.id;
                        article.dataset.cardLink = `/tasks/${t.id}`;
                        article.style.animation = 'highlightTaskPulse 2.5s ease';
                        article.style.cursor = 'pointer';

                        const formatDateStr = (dStr) => {
                            if (!dStr) return '';
                            const d = new Date(dStr);
                            if (isNaN(d.getTime())) return dStr;
                            return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
                        };

                        const byName = Number(t.created_by) === myUserId ? 'You' : (t.creator_name || 'You');
                        const toName = assignedIds.includes(myUserId) && assignedIds.length === 1 ? 'You' : (t.assigned_name || 'You');
                        const projName = t.project_name || 'No project';
                        const isEmptyProj = !t.project_name || String(t.project_name).toLowerCase().trim() === 'no project';
                        const taskNum = t.task_number || t.id;
                        const liveStatusDisplay = ['cancelled', 'closed', '3'].includes(String(t.status || '').trim().toLowerCase()) ? 'Closed' : t.status;

                        article.innerHTML = `
                            <!-- DESKTOP / IPAD VIEW (min-width: 769px) -->
                            <div class="tc-desktop-view">
                                <!-- 1: Task number centered -->
                                <div class="tc-desk-left-col">
                                    <span class="tc-desk-num">#${taskNum}</span>
                                </div>

                                <!-- 2: Task title on top, Project row below, Metadata -->
                                <div class="tc-desk-body">
                                    <!-- Line 1: Task title on top with badges -->
                                    <div class="tc-desk-title-row">
                                        <a href="/tasks/${t.id}" class="tc-desk-title">
                                            ${t.title}
                                        </a>

                                        ${t.is_routine ? `
                                            <span class="status-chip routine-chip">
                                                <i class="fa-solid fa-repeat"></i> Routine
                                            </span>
                                        ` : ''}
                                        ${isPureSelf ? `
                                            <span class="status-chip self-task">
                                                <i class="fa-solid fa-user-check"></i> Self Task
                                            </span>
                                        ` : ''}
                                        ${t.is_forwarded ? `
                                            <span class="status-chip forwarded">
                                                <i class="fa-solid fa-share"></i> Forwarded
                                            </span>
                                        ` : ''}
                                        ${(t.status === 'Completed' || t.status === '2') ? (
                                            t.is_verified ? `
                                                <span class="status-chip verified-chip" title="Verified by ${t.verifier_name || 'Manager'}">
                                                    <i class="fa-solid fa-certificate"></i> Verified
                                                </span>
                                            ` : `
                                                <span class="status-chip awaiting-chip" title="Awaiting Manager Verification">
                                                    <i class="fa-solid fa-triangle-exclamation"></i> Awaiting Verification
                                                </span>
                                            `
                                        ) : ''}
                                    </div>

                                    <!-- Line 2: Folder icon + project name in distinct color -->
                                    <div class="tc-desk-proj-row">
                                        <span class="tc-desk-project-tag">
                                            <i class="fa-solid fa-folder-open"></i> ${projName}
                                        </span>
                                    </div>

                                    <!-- 3: By: ..., To: ..., On: ..., Due: ... all on one line -->
                                    <div class="tc-desk-meta-row">
                                        <span class="tc-meta-item tc-meta-by"><span class="tc-lbl">By:</span> <span class="tc-val">${formatShortName(byName)}</span></span>
                                        <span class="tc-meta-item tc-meta-to" title="${toName}"><span class="tc-lbl">To:</span> <span class="tc-val">${formatShortName(toName)}</span></span>
                                        <span class="tc-meta-item tc-meta-on"><span class="tc-lbl">On:</span> <span class="tc-val">${formatDateStr(t.created_at)}</span></span>
                                        <span class="tc-meta-item tc-meta-due"><span class="tc-lbl">Due:</span> <span class="tc-val">${formatDateStr(t.due_date)}</span></span>
                                    </div>
                                </div>

                                <!-- Right side: Priority badge & Status chip -->
                                <div class="tc-desktop-right tc-desk-right">
                                    <span class="tc-priority-pill ${(t.priority || 'medium').toLowerCase()}">
                                        ${String(t.priority || 'Medium').toUpperCase()}
                                    </span>
                                    <span class="status-chip task-status-pill ${t.is_overdue ? 'overdue' : String(liveStatusDisplay || 'Pending').toLowerCase().replaceAll(' ', '-')}">
                                        ${t.is_overdue ? 'Overdue' : liveStatusDisplay}
                                    </span>
                                </div>
                            </div>

                            <!-- MOBILE VIEW (max-width: 768px): ORIGINAL MOBILE LAYOUT -->
                            <div class="tc-mobile-view">
                                <div class="entity-title">
                                    <div class="task-title-row" style="display: flex; align-items: center; gap: 5px; flex-wrap: nowrap; overflow: hidden; width: 100%;">
                                        <a href="/tasks/${t.id}" style="font-weight: 600; font-size: 14px; color: #0f172a; text-decoration: none; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: 1 1 auto; min-width: 40px;">
                                            ${t.title}
                                        </a>

                                        ${t.is_routine ? `
                                            <span class="status-chip routine-chip" style="padding:2px 6px;font-size:9px;font-weight:700;display:inline-flex;align-items:center;gap:3px;flex:0 0 auto;margin:0!important;">
                                                <i class="fa-solid fa-repeat"></i> Routine
                                            </span>
                                        ` : ''}

                                        ${isPureSelf ? `
                                            <span class="status-chip self-task" style="background:#e0e7ff;color:#4338ca;border:1px solid #c7d2fe;padding:2px 6px;font-size:9px;font-weight:700;display:inline-flex;align-items:center;gap:3px;flex:0 0 auto;margin:0!important;">
                                                <i class="fa-solid fa-user-check"></i> Self Task
                                            </span>
                                        ` : ''}

                                        <span class="priority-pill ${(t.priority || 'medium').toLowerCase()}" style="font-weight:700; font-size:9px; padding:2px 6px; border-radius:99px; flex:0 0 auto; margin:0!important;">
                                            <i class="fa-solid fa-flag"></i> ${t.priority || 'Medium'}
                                        </span>

                                        ${t.is_forwarded ? `
                                            <span class="status-chip forwarded" style="background:#e0f2fe;color:#0369a1;border:1px solid #bae6fd;padding:2px 6px;font-size:9px;font-weight:700;flex:0 0 auto;margin:0!important;">
                                                <i class="fa-solid fa-share"></i> Forwarded
                                            </span>
                                        ` : ''}

                                        <span
                                            class="status-chip task-status-pill ${t.is_overdue ? 'overdue' : String(liveStatusDisplay || 'Pending').toLowerCase().replaceAll(' ', '-')}"
                                            style="flex:0 0 auto; font-size:9px; padding:2px 6px; margin:0!important;"
                                        >
                                            ${t.is_overdue ? 'Overdue' : liveStatusDisplay}
                                        </span>

                                        ${(t.status === 'Completed' || t.status === '2') ? (
                                            t.is_verified ? `
                                                <span class="status-chip verified-chip" title="Verified by ${t.verifier_name || 'Manager'}">
                                                    <i class="fa-solid fa-certificate"></i> Verified
                                                </span>
                                            ` : `
                                                <span class="status-chip awaiting-chip" title="Awaiting Manager Verification">
                                                    <i class="fa-solid fa-triangle-exclamation"></i> Awaiting Verification
                                                </span>
                                            `
                                        ) : ''}
                                    </div>

                                    <small style="display: flex; align-items: center; gap: 6px; color: #3b68b7; font-weight: 600; margin-top: 2px; font-size: 11px; flex-wrap: wrap;">
                                        <span><i class="fa-solid fa-folder-open" style="margin-right: 3px;"></i>${projName}</span>
                                        <span style="color: #64748b; font-weight: 600;">#${taskNum}</span>
                                    </small>
                                </div>

                                <div class="entity-meta">
                                    <small>Assigned By</small>
                                    <b>${formatShortName(byName)}</b>
                                </div>

                                <div class="entity-meta">
                                    <small>Assigned To</small>
                                    <b>${formatShortName(toName)}</b>
                                </div>

                                <div class="entity-meta">
                                    <small>Assigned on</small>
                                    <b>${formatDateStr(t.created_at)}</b>
                                </div>

                                <div class="entity-meta" style="text-align: right;">
                                    <small>Due date</small>
                                    <b>${formatDateStr(t.due_date)}</b>
                                </div>
                            </div>
                        `;

                        article.addEventListener('click', event => {
                            if (event.target.closest('a,button,input,select,form')) return;
                            location.href = `/tasks/${t.id}`;
                        });

                        listContainer.prepend(article);
                    });

                    const emptyMsg = listContainer.querySelector('.filter-empty');
                    if (emptyMsg) emptyMsg.style.display = 'none';

                    const bar = document.querySelector('.compact-filter');
                    if (bar && window.applyCompactFilter) {
                        window.applyCompactFilter(bar);
                    }
                }

                lastTaskId = data.maxTaskId;
            }
        } catch (err) {
            // Background sync error silent catch
        }
    }

    setInterval(pollUpdates, 3000);
    setTimeout(pollUpdates, 1000);
})();

// Validate Manager selection before submitting Create Project form
document.addEventListener('submit', function(e) {
    const form = e.target;
    if (form && (form.id === 'create-project-form' || (form.getAttribute('action') === '/projects' && form.getAttribute('method')?.toLowerCase() === 'post'))) {
        const isEdit = form.querySelector('input[name="id"]');
        if (isEdit) return;

        const managerInputs = form.querySelectorAll('input[name="manager_id"]');
        const hasManager = Array.from(managerInputs).some(inp => Boolean(inp.value && inp.value.trim()));

        if (!hasManager) {
            e.preventDefault();
            e.stopPropagation();
            if (window.showAlertDialog) {
                window.showAlertDialog({
                    title: 'Select Manager',
                    message: '⚠️ Please select at least one Manager before assigning the project.'
                });
            } else {
                alert('⚠️ Please select at least one Manager before assigning the project.');
            }
            return false;
        }
    }
}, true);

document.addEventListener('click', function(e) {
    const btn = e.target.closest('#btn-assign-project, form[action="/projects"] button.primary');
    if (btn) {
        const form = btn.closest('form');
        if (form && !form.querySelector('input[name="id"]')) {
            const managerInputs = form.querySelectorAll('input[name="manager_id"]');
            const hasManager = Array.from(managerInputs).some(inp => Boolean(inp.value && inp.value.trim()));
            if (!hasManager) {
                e.preventDefault();
                e.stopPropagation();
                if (window.showAlertDialog) {
                    window.showAlertDialog({
                        title: 'Select Manager',
                        message: '⚠️ Please select at least one Manager before assigning the project.'
                    });
                } else {
                    alert('⚠️ Please select at least one Manager before assigning the project.');
                }
                return false;
            }
        }
    }
}, true);
// Global Floating Toast System
window.showToast = function(titleOrMessage, subtitleOrType, duration = 3500) {
    let existing = document.querySelector('.success-toast, .app-toast');
    if (existing) existing.remove();

    const toast = document.createElement('div');
    toast.className = 'success-toast';

    let title = 'Update successful';
    let subtitle = titleOrMessage || '';
    let icon = 'fa-circle-check';
    let type = 'success';

    if (typeof subtitleOrType === 'string') {
        if (['success', 'info', 'warning', 'error'].includes(subtitleOrType)) {
            type = subtitleOrType;
            subtitle = titleOrMessage || '';
            if (type === 'info' || type === 'warning') {
                title = 'Task Alert';
                icon = 'fa-bell';
            } else if (type === 'error') {
                title = 'Error';
                icon = 'fa-circle-xmark';
            } else {
                title = 'Update successful';
                icon = 'fa-circle-check';
            }
        } else {
            title = titleOrMessage;
            subtitle = subtitleOrType;
        }
    } else if (titleOrMessage) {
        subtitle = titleOrMessage;
    }

    if (type === 'error') {
        icon = 'fa-circle-xmark';
        toast.style.borderColor = '#fca5a5';
        toast.style.background = '#fef2f2';
        toast.style.color = '#991b1b';
    } else if (type === 'info' || type === 'warning') {
        toast.style.borderColor = '#bae6fd';
        toast.style.background = '#f0f9ff';
        toast.style.color = '#0369a1';
    }

    toast.innerHTML = `
        <i class="fa-solid ${icon}"></i>
        <span>
            <b>${title}</b>
            <small>${subtitle}</small>
        </span>
        <button type="button" class="toast-close-btn" onclick="this.parentElement.remove()">&times;</button>
    `;

    document.body.appendChild(toast);

    setTimeout(() => {
        toast.classList.add('hide');
        setTimeout(() => toast.remove(), 300);
    }, duration);
};

// Auto-dismiss any server-rendered .success-toast after 3.5 seconds
document.addEventListener('DOMContentLoaded', () => {
    const serverToasts = document.querySelectorAll('.success-toast');
    serverToasts.forEach(toast => {
        if (!toast.querySelector('.toast-close-btn')) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'toast-close-btn';
            btn.innerHTML = '&times;';
            btn.onclick = () => toast.remove();
            toast.appendChild(btn);
        }
        setTimeout(() => {
            toast.classList.add('hide');
            setTimeout(() => toast.remove(), 300);
        }, 3500);
    });

    // TVA Theme Picker — Pill + Floating Popup
    const tvaPickers = document.querySelectorAll('.tva-theme-picker');
    if (tvaPickers.length > 0) {
        const TVA_THEMES = {
            'light':      { icon: '☀️', name: 'Light Theme' },
            'dark':       { icon: '🌙', name: 'Dark Theme' },
            'gray-glass': { icon: '💎', name: 'Gray Glass'  }
        };

        const getActiveTheme = () =>
            localStorage.getItem('tva_theme') ||
            (document.documentElement.classList.contains('dark-theme') ? 'dark' :
             document.documentElement.classList.contains('gray-glass-theme') ? 'gray-glass' : 'light');

        const closeAllPopups = () => {
            tvaPickers.forEach(p => {
                const popup = p.querySelector('.tva-theme-popup');
                if (popup) popup.style.display = 'none';
                p.classList.remove('open');
            });
        };

        const openPopup = (picker) => {
            closeAllPopups();
            const popup = picker.querySelector('.tva-theme-popup');
            if (popup) popup.style.display = 'flex';
            picker.classList.add('open');
        };

        const applyTheme = (theme) => {
            document.documentElement.classList.remove('dark-theme', 'gray-glass-theme');
            if (theme === 'dark')            document.documentElement.classList.add('dark-theme');
            else if (theme === 'gray-glass') document.documentElement.classList.add('gray-glass-theme');
            localStorage.setItem('tva_theme', theme);
            syncUI(theme);
        };

        // Theme palette for pill + popup per theme
        const THEME_PALETTE = {
            'light': {
                pillBg: 'rgba(255,255,255,0.78)',
                pillBorder: '1.5px solid rgba(59,104,183,0.28)',
                pillColor: '#1e293b',
                pillShadow: '0 2px 8px rgba(15,23,42,0.09)',
                popupBg: '#f1f5f9',
                popupBorder: '1px solid #d8e2f0',
                popupShadow: '0 10px 28px rgba(15,23,42,0.16)',
                optColor: '#1e293b',
                activeOptBg: 'rgba(59,104,183,0.08)',
                activeOptColor: '#3b68b7',
                hoverBg: 'rgba(59,104,183,0.06)',
                tickColor: '#3b68b7',
            },
            'dark': {
                pillBg: 'rgba(30,41,59,0.85)',
                pillBorder: '1.5px solid rgba(255,255,255,0.15)',
                pillColor: '#e2e8f0',
                pillShadow: '0 2px 10px rgba(0,0,0,0.35)',
                popupBg: '#1e293b',
                popupBorder: '1px solid rgba(255,255,255,0.1)',
                popupShadow: '0 12px 32px rgba(0,0,0,0.5)',
                optColor: '#94a3b8',
                activeOptBg: 'rgba(96,165,250,0.18)',
                activeOptColor: '#93c5fd',
                hoverBg: 'rgba(96,165,250,0.1)',
                tickColor: '#60a5fa',
            },
            'gray-glass': {
                pillBg: 'rgba(255,255,255,0.38)',
                pillBorder: '1.5px solid rgba(255,255,255,0.6)',
                pillColor: '#0f172a',
                pillShadow: '0 2px 8px rgba(0,0,0,0.08)',
                popupBg: '#f1f5f9',
                popupBorder: '1px solid #d8e2f0',
                popupShadow: '0 10px 28px rgba(15,23,42,0.14)',
                optColor: '#1e293b',
                activeOptBg: 'rgba(255,255,255,0.7)',
                activeOptColor: '#0f172a',
                hoverBg: 'rgba(255,255,255,0.5)',
                tickColor: '#334155',
            }
        };

        const syncUI = (theme) => {
            const meta = TVA_THEMES[theme] || TVA_THEMES['light'];
            const pal = THEME_PALETTE[theme] || THEME_PALETTE['light'];
            tvaPickers.forEach(picker => {
                // Update pill label
                const iconEl = picker.querySelector('.tva-pill-icon');
                const nameEl = picker.querySelector('.tva-pill-name');
                if (iconEl) iconEl.textContent = meta.icon;
                if (nameEl) nameEl.textContent = meta.name;

                // Update pill styles
                const pill = picker.querySelector('.tva-theme-pill');
                if (pill) {
                    pill.style.background = pal.pillBg;
                    pill.style.border = pal.pillBorder;
                    pill.style.color = pal.pillColor;
                    pill.style.boxShadow = pal.pillShadow;
                }

                // Update popup styles
                const popup = picker.querySelector('.tva-theme-popup');
                if (popup) {
                    popup.style.background = pal.popupBg;
                    popup.style.border = pal.popupBorder;
                    popup.style.boxShadow = pal.popupShadow;
                }

                // Update option rows
                picker.querySelectorAll('.tva-theme-opt').forEach(btn => {
                    const tick = btn.querySelector('.tva-opt-tick');
                    const isActive = btn.dataset.theme === theme;
                    if (tick) {
                        tick.style.display = isActive ? 'inline-block' : 'none';
                        tick.style.color = pal.tickColor;
                    }
                    btn.style.fontWeight = isActive ? '700' : '500';
                    btn.style.background = isActive ? pal.activeOptBg : 'transparent';
                    btn.style.color = isActive ? pal.activeOptColor : pal.optColor;
                    btn.onmouseenter = () => {
                        if (!isActive) btn.style.background = pal.hoverBg;
                    };
                    btn.onmouseleave = () => {
                        if (!isActive) btn.style.background = 'transparent';
                    };
                });
            });
        };

        // Init
        syncUI(getActiveTheme());

        tvaPickers.forEach(picker => {
            const pill = picker.querySelector('.tva-theme-pill');

            pill.addEventListener('click', (e) => {
                e.stopPropagation();
                const popup = picker.querySelector('.tva-theme-popup');
                const isOpen = picker.classList.contains('open');
                closeAllPopups();
                if (!isOpen) openPopup(picker);
            });

            picker.querySelectorAll('.tva-theme-opt').forEach(btn => {
                btn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    applyTheme(btn.dataset.theme);
                    closeAllPopups();
                });
            });
        });

        // Close on outside click or Escape
        document.addEventListener('click', closeAllPopups);
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') closeAllPopups();
        });
    }

    // Workspace / Organization Switcher Dropdown & API
    const orgBtn = document.getElementById('tvaOrgDropdownBtn');
    const orgPopup = document.getElementById('tvaOrgPopup');
    if (orgBtn && orgPopup) {
        orgBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const isOpen = orgPopup.style.display === 'flex';
            orgPopup.style.display = isOpen ? 'none' : 'flex';
        });
        document.addEventListener('click', (e) => {
            if (!orgPopup.contains(e.target) && e.target !== orgBtn) {
                orgPopup.style.display = 'none';
            }
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') orgPopup.style.display = 'none';
        });
    }

    window.switchActiveOrg = async function(orgId) {
        try {
            const res = await fetch('/api/organization/switch', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
                body: JSON.stringify({ organization_id: orgId })
            });
            const data = await res.json();
            if (data.success) {
                window.location.reload();
            } else {
                alert(data.message || 'Could not switch organization');
            }
        } catch (err) {
            alert('Switch failed: ' + err.message);
        }
    };

    // ==========================================
    // Chrome / Google Style Multi-Account Profiles
    // ==========================================
    const TVA_PROFILES_KEY = 'tva_saved_profiles';

    function getSavedProfiles() {
        try {
            const raw = localStorage.getItem(TVA_PROFILES_KEY);
            return raw ? JSON.parse(raw) : [];
        } catch(e) {
            return [];
        }
    }

    function saveProfiles(list) {
        try {
            localStorage.setItem(TVA_PROFILES_KEY, JSON.stringify(list));
        } catch(e) {}
    }

    function syncCurrentAccount() {
        const cur = window.TVA_CURRENT_ACCOUNT;
        if (!cur || !cur.id) return;
        const list = getSavedProfiles();
        const existingIdx = list.findIndex(p => Number(p.id) === Number(cur.id));
        const profileObj = {
            id: cur.id,
            name: cur.name,
            email: cur.email,
            role: cur.role,
            orgId: cur.organization_id,
            orgName: cur.organization_name || 'Workspace',
            photo: cur.photo || '',
            token: cur.token || ''
        };
        if (existingIdx >= 0) {
            list[existingIdx] = profileObj;
        } else {
            list.unshift(profileObj);
        }
        saveProfiles(list);
    }

    function renderOtherProfiles() {
        const container = document.getElementById('tvaOtherProfilesContainer');
        const countSpan = document.getElementById('tvaProfilesCount');
        if (!container) return;

        const currentId = window.TVA_CURRENT_ACCOUNT ? Number(window.TVA_CURRENT_ACCOUNT.id) : null;
        const allProfiles = getSavedProfiles();
        const otherProfiles = allProfiles.filter(p => Number(p.id) !== currentId);

        if (countSpan) {
            countSpan.textContent = otherProfiles.length > 0 ? `(${otherProfiles.length})` : '';
        }

        if (otherProfiles.length === 0) {
            container.innerHTML = `
                <div class="tva-profile-empty">
                    No other accounts added yet.<br>Click below to sign into another account.
                </div>
            `;
            return;
        }

        const colors = [
            'linear-gradient(135deg, #10b981, #059669)',
            'linear-gradient(135deg, #f59e0b, #d97706)',
            'linear-gradient(135deg, #8b5cf6, #6d28d9)',
            'linear-gradient(135deg, #ec4899, #be185d)',
            'linear-gradient(135deg, #06b6d4, #0e7490)'
        ];

        container.innerHTML = otherProfiles.map((p, idx) => {
            const initial = (p.name || 'U').charAt(0).toUpperCase();
            const grad = colors[idx % colors.length];
            return `
                <div class="tva-profile-item" onclick="switchTvaProfile(${p.id}, '${p.token}')">
                    <div class="tva-profile-item-left">
                        <div class="tva-profile-item-avatar" style="background:${grad};">
                            ${initial}
                        </div>
                        <div class="tva-profile-item-text">
                            <div class="tva-profile-item-name">${p.name || ''}</div>
                            <div class="tva-profile-item-meta">
                                ${p.email || ''} • <span class="tva-profile-item-org">${p.orgName || 'Org'}</span>
                            </div>
                        </div>
                    </div>
                    <button type="button" class="tva-profile-item-remove" onclick="removeTvaProfile(${p.id}, event)" title="Remove account from list">
                        <i class="fa-solid fa-xmark"></i>
                    </button>
                </div>
            `;
        }).join('');
    }

    // Initialize Profile Switcher
    syncCurrentAccount();
    renderOtherProfiles();

    const profileBtn = document.getElementById('tvaProfileBtn');
    const profileMenu = document.getElementById('tvaProfileMenu');
    if (profileBtn && profileMenu) {
        profileBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const isOpen = profileMenu.style.display === 'block';
            profileMenu.style.display = isOpen ? 'none' : 'block';
            if (!isOpen) renderOtherProfiles();
        });
        document.addEventListener('click', (e) => {
            if (!profileMenu.contains(e.target) && e.target !== profileBtn) {
                profileMenu.style.display = 'none';
            }
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') profileMenu.style.display = 'none';
        });
    }

    window.openAddAccountModal = function() {
        if (profileMenu) profileMenu.style.display = 'none';
        const modal = document.getElementById('tvaAddAccountModal');
        if (modal) {
            modal.style.display = 'flex';
            document.getElementById('tvaAddEmail').value = '';
            document.getElementById('tvaAddPassword').value = '';
            const alertBox = document.getElementById('tvaAddAccountAlert');
            if (alertBox) alertBox.style.display = 'none';
            setTimeout(() => document.getElementById('tvaAddEmail').focus(), 50);
        }
    };

    window.closeAddAccountModal = function() {
        const modal = document.getElementById('tvaAddAccountModal');
        if (modal) modal.style.display = 'none';
    };

    window.submitAddAccount = async function(e) {
        e.preventDefault();
        const email = document.getElementById('tvaAddEmail').value.trim();
        const password = document.getElementById('tvaAddPassword').value;
        const btn = document.getElementById('btnSubmitAddAccount');
        const alertBox = document.getElementById('tvaAddAccountAlert');

        btn.disabled = true;
        btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Signing in...`;
        if (alertBox) alertBox.style.display = 'none';

        try {
            const res = await fetch('/api/account/add', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
                body: JSON.stringify({ email, password })
            });
            const data = await res.json();
            if (data.success && data.account) {
                // Save new profile to localStorage
                const list = getSavedProfiles();
                const existingIdx = list.findIndex(p => Number(p.id) === Number(data.account.id));
                const newProfile = {
                    id: data.account.id,
                    name: data.account.name,
                    email: data.account.email,
                    role: data.account.role,
                    orgId: data.account.organization_id,
                    orgName: data.account.organization_name,
                    photo: data.account.photo || '',
                    token: data.account.token
                };
                if (existingIdx >= 0) {
                    list[existingIdx] = newProfile;
                } else {
                    list.unshift(newProfile);
                }
                saveProfiles(list);

                window.location.href = data.redirectUrl || '/dashboard';
            } else {
                btn.disabled = false;
                btn.innerHTML = `<i class="fa-solid fa-arrow-right-to-bracket"></i> Sign In &amp; Add`;
                if (alertBox) {
                    alertBox.style.display = 'block';
                    alertBox.style.background = '#fef2f2';
                    alertBox.style.color = '#b91c1c';
                    alertBox.style.border = '1px solid #fecaca';
                    alertBox.textContent = data.message || 'Invalid email or password';
                }
            }
        } catch (err) {
            btn.disabled = false;
            btn.innerHTML = `<i class="fa-solid fa-arrow-right-to-bracket"></i> Sign In &amp; Add`;
            if (alertBox) {
                alertBox.style.display = 'block';
                alertBox.style.background = '#fef2f2';
                alertBox.style.color = '#b91c1c';
                alertBox.style.border = '1px solid #fecaca';
                alertBox.textContent = 'Connection error: ' + err.message;
            }
        }
    };

    window.switchTvaProfile = async function(userId, token) {
        try {
            const res = await fetch('/api/account/switch-profile', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
                body: JSON.stringify({ userId, token })
            });
            const data = await res.json();
            if (data.success) {
                window.location.href = data.redirectUrl || '/dashboard';
            } else {
                alert(data.message || 'Could not switch profile');
            }
        } catch (err) {
            alert('Switch profile error: ' + err.message);
        }
    };

    window.removeTvaProfile = function(userId, e) {
        if (e) e.stopPropagation();
        if (!confirm('Remove this account profile from your saved list?')) return;
        const list = getSavedProfiles().filter(p => Number(p.id) !== Number(userId));
        saveProfiles(list);
        renderOtherProfiles();
    };

    window.signOutAllProfiles = function() {
        if (!confirm('Sign out of all saved accounts?')) return;
        try {
            localStorage.removeItem(TVA_PROFILES_KEY);
        } catch(e) {}
        const form = document.createElement('form');
        form.method = 'POST';
        form.action = '/logout';
        document.body.appendChild(form);
        form.submit();
    };

    // Enforce bounded 2-decimal (.00) format on all Estimated Hours inputs
    document.querySelectorAll('input[name="estimated_hours"]').forEach(function(inp) {
        const maxHours = Number(inp.getAttribute('data-max-hours') || inp.getAttribute('max')) || 999;

        const formatTwoDecimals = function() {
            const raw = String(inp.value || '').trim();
            if (!raw) return;
            let num = parseFloat(raw);
            if (!Number.isFinite(num) || num < 0) num = 0;
            if (num > maxHours) num = maxHours;
            inp.value = num.toFixed(2);
        };

        if (String(inp.value || '').trim() !== '') {
            formatTwoDecimals();
        }

        inp.addEventListener('keydown', function(e) {
            if (['e', 'E', '+', '-'].includes(e.key)) {
                e.preventDefault();
            }
        });

        inp.addEventListener('input', function() {
            let v = String(inp.value || '');
            if (!v) return;
            const dotIdx = v.indexOf('.');
            if (dotIdx !== -1 && v.length - dotIdx - 1 > 2) {
                v = v.slice(0, dotIdx + 3);
                inp.value = v;
            }
            const num = parseFloat(v);
            if (Number.isFinite(num) && num > maxHours) {
                inp.value = String(maxHours);
            }
        });

        inp.addEventListener('blur', formatTwoDecimals);
        const parentForm = inp.closest('form');
        if (parentForm) {
            parentForm.addEventListener('submit', formatTwoDecimals);
        }
    });
});
