(function () {
    'use strict';

    const session = window.ToolSession;
    const { bind, date, describe, has, message } = window.ToolI18n;
    const { badge, feedback } = window.ToolUi;
    const form = document.getElementById('createUserForm');
    const createButton = document.getElementById('createUserButton');
    const createError = document.getElementById('adminError');
    const createSuccess = document.getElementById('adminSuccess');
    const refreshButton = document.getElementById('refreshAudit');
    const auditError = document.getElementById('auditError');
    const auditRows = document.getElementById('auditRows');

    function auditRow(item) {
        const row = document.createElement('tr');
        const values = [
            () => date(item.created_at),
            item.username || message('admin.system'),
            message(has('audit.' + item.action) ? 'audit.' + item.action : 'audit.other'),
            item.service || '—',
        ];
        for (const value of values) {
            const cell = document.createElement('td');
            bind(cell, value);
            row.append(cell);
        }
        const status = row.insertCell();
        const outcome = item.outcome ?? '';
        status.append(badge('audit', outcome.startsWith('UPSTREAM_') ? 'failed' : outcome));
        if (outcome) status.title = outcome;
        return row;
    }

    function showAuditMessage(content) {
        const row = document.createElement('tr');
        const cell = document.createElement('td');
        cell.colSpan = 5;
        bind(cell, content);
        row.append(cell);
        auditRows.replaceChildren(row);
    }

    async function loadAudit() {
        refreshButton.disabled = true;
        auditError.hidden = true;
        try {
            await session.ready;
            const { items } = await session.request('/api/admin/audit?limit=20');
            if (items.length) auditRows.replaceChildren(...items.map(auditRow));
            else showAuditMessage(message('admin.auditEmpty'));
        } catch (error) {
            showAuditMessage(message('admin.auditError'));
            bind(auditError, describe(error));
            auditError.hidden = false;
        } finally {
            refreshButton.disabled = false;
        }
    }

    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (createButton.disabled) return;
        createError.hidden = true;
        createSuccess.hidden = true;
        createButton.disabled = true;

        try {
            await session.ready;
            const { user } = await session.request('/api/admin/users', {
                body: Object.fromEntries(new FormData(form)),
                method: 'POST',
            });
            form.reset();
            feedback(createSuccess, message('admin.userCreated', { name: user.username }));
            createSuccess.hidden = false;
            await loadAudit();
        } catch (error) {
            feedback(createError, describe(error), true);
            createError.hidden = false;
        } finally {
            createButton.disabled = false;
        }
    });

    refreshButton.addEventListener('click', loadAudit);
    loadAudit();
}());
