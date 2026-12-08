(function () {
    'use strict';

    const { bind, date: formatDate, decimal, describe, has, message } = window.ToolI18n;
    const POLL_INTERVAL_MS = 2_000;
    const POLL_TIMEOUT_MS = 120_000;
    const { badge, icon, setBadge } = window.ToolUi;
    const terminalStatuses = new Set(['done', 'failed', 'canceled']);
    const state = { current: null, pollTimer: null, pollStartedAt: 0, pollVersion: 0, services: [] };

    const elements = {
        balanceValue: document.getElementById('balanceValue'),
        cancelTask: document.getElementById('cancelTask'),
        chargedAmount: document.getElementById('chargedAmount'),
        dynamicFields: document.getElementById('dynamicFields'),
        estimatedCost: document.getElementById('estimatedCost'),
        historyList: document.getElementById('historyList'),
        lookupError: document.getElementById('lookupError'),
        lookupForm: document.getElementById('lookupForm'),
        refreshBalance: document.getElementById('refreshBalance'),
        refreshHistory: document.getElementById('refreshHistory'),
        reservedAmount: document.getElementById('reservedAmount'),
        resultOutput: document.getElementById('resultOutput'),
        serviceDescription: document.getElementById('serviceDescription'),
        serviceSelect: document.getElementById('serviceSelect'),
        submitLookup: document.getElementById('submitLookup'),
        taskDetails: document.getElementById('taskDetails'),
        taskEmpty: document.getElementById('taskEmpty'),
        taskId: document.getElementById('taskId'),
        taskMessage: document.getElementById('taskMessage'),
        taskStatus: document.getElementById('taskStatus'),
        taskTitle: document.getElementById('taskTitle'),
        toastRegion: document.getElementById('toastRegion'),
    };

    function toast(title, message, isError = false) {
        window.ToolUi.toast(elements.toastRegion, title, message, isError);
    }

    function money(value) {
        if (value === null || value === undefined || value === '') return '—';
        return /^-?\d+(?:\.\d+)?$/.test(String(value)) ? decimal(value, 2) + ' credits' : String(value);
    }

    function serviceById(id) {
        return state.services.find((service) => service.id === id) || null;
    }

    function createField(field) {
        const label = document.createElement('label');
        if (field.id === 'address') label.className = 'wide';
        const caption = document.createElement('span');
        bind(caption, message('fields.' + field.id));
        const input = document.createElement('input');
        input.name = field.id;
        input.required = true;
        input.type = field.type || 'text';
        if (field.maxlength) input.maxLength = field.maxlength;
        if (field.inputmode) input.inputMode = field.inputmode;
        input.autocomplete = 'off';
        if (field.id === 'state') input.placeholder = 'CA';
        if (field.id === 'zipcode') input.pattern = '\\d{5}';
        if (field.id === 'phone') bind(input, message('lookup.phonePlaceholder'), 'placeholder');
        label.append(caption, input);
        return label;
    }

    function renderService() {
        const service = serviceById(elements.serviceSelect.value);
        elements.dynamicFields.replaceChildren();
        if (!service) {
            bind(elements.serviceDescription, '');
            bind(elements.estimatedCost, '—');
            return;
        }
        const fragment = document.createDocumentFragment();
        service.fields.forEach((field) => fragment.appendChild(createField(field)));
        elements.dynamicFields.appendChild(fragment);
        const key = 'services.' + service.id + '.description';
        bind(elements.serviceDescription, has(key) ? message(key) : service.description);
        bind(elements.estimatedCost, () => money(service.estimated_cost));
    }

    async function loadServices() {
        const data = await window.ToolSession.request('/api/lookup/services');
        state.services = data.services;
        elements.serviceSelect.replaceChildren();
        data.services.forEach((service) => {
            const option = document.createElement('option');
            option.value = service.id;
            bind(option, () => `${service.name} · ${money(service.estimated_cost)}`);
            elements.serviceSelect.appendChild(option);
        });
        renderService();
    }

    async function loadBalance() {
        bind(elements.balanceValue, message('common.loading'));
        try {
            const data = await window.ToolSession.request('/api/lookup/balance');
            bind(elements.balanceValue, data.active ? () => money(data.balance) : message('lookup.inactive'));
        } catch (error) {
            bind(elements.balanceValue, message('lookup.unavailable'));
            toast(message('lookup.balanceError'), describe(error), true);
        }
    }

    function showTaskBase(task) {
        elements.taskEmpty.hidden = true;
        elements.taskDetails.hidden = false;
        bind(elements.taskTitle, serviceById(task.service)?.name || message('lookup.task'));
        elements.taskId.textContent = task.lookup_id;
        bind(elements.reservedAmount, () => money(task.reserved_amount));
        bind(elements.chargedAmount, () => money(task.charged_amount));
        setBadge(elements.taskStatus, 'lookup', task.status);
        elements.cancelTask.hidden = terminalStatuses.has(task.status);
        elements.cancelTask.disabled = terminalStatuses.has(task.status);
    }

    function formatResult(result) {
        if (result === null || result === undefined) return message('lookup.noResult');
        if (typeof result === 'string') return result;
        return JSON.stringify(result, null, 2);
    }

    function stopPolling() {
        state.pollVersion += 1;
        if (state.pollTimer) window.clearTimeout(state.pollTimer);
        state.pollTimer = null;
    }

    async function pollCurrent() {
        if (!state.current) return;
        const version = state.pollVersion;
        try {
            const task = await window.ToolSession.request(`/api/lookups/${encodeURIComponent(state.current.lookup_id)}`);
            if (version !== state.pollVersion) return;
            state.current = { ...state.current, ...task };
            showTaskBase(state.current);
            const responses = Object.fromEntries(Object.entries({
                create_task: task.create_response,
                check_task: task.check_response,
                stop_task: task.stop_response,
            }).filter(([, value]) => value != null));
            bind(elements.resultOutput, formatResult(Object.keys(responses).length ? responses : task.result));
            bind(elements.taskMessage, task.error ? message('lookup.failedMessage') : task.status === 'processing' ? message('lookup.checking') : '');
            if (terminalStatuses.has(task.status)) {
                stopPolling();
                await loadHistory();
                await loadBalance();
                return;
            }
        } catch (error) {
            if (version !== state.pollVersion) return;
            bind(elements.taskMessage, describe(error));
            if ([401, 404].includes(error.status)) {
                stopPolling();
                return;
            }
        }

        if (Date.now() - state.pollStartedAt >= POLL_TIMEOUT_MS) {
            stopPolling();
            setBadge(elements.taskStatus, 'lookup', 'timeout');
            bind(elements.taskMessage, message('lookup.timeoutHelp'));
            return;
        }
        state.pollTimer = window.setTimeout(pollCurrent, POLL_INTERVAL_MS);
    }

    async function createLookup(event) {
        event.preventDefault();
        elements.lookupError.hidden = true;
        if (!elements.lookupForm.reportValidity()) return;
        const service = serviceById(elements.serviceSelect.value);
        if (!service) return;

        const formData = new FormData(elements.lookupForm);
        const input = {};
        service.fields.forEach((field) => { input[field.id] = String(formData.get(field.id) || ''); });
        const requestBody = {
            case_reference: String(formData.get('case_reference') || ''),
            consent_confirmed: formData.get('consent_confirmed') === 'on',
            input,
            purpose: String(formData.get('purpose') || ''),
            service: service.id,
        };

        elements.submitLookup.disabled = true;
        bind(elements.submitLookup.querySelector('[data-action-text]'), message('lookup.creating'));
        try {
            const created = await window.ToolSession.request('/api/lookups', { body: requestBody, method: 'POST' });
            stopPolling();
            state.current = { ...created, service: service.id, charged_amount: null };
            state.pollStartedAt = Date.now();
            showTaskBase(state.current);
            bind(elements.resultOutput, message('lookup.waitResult'));
            bind(elements.taskMessage, message('lookup.createdMessage'));
            elements.lookupForm.reset();
            elements.serviceSelect.value = service.id;
            renderService();
            toast(message('lookup.created'), message('lookup.waitMessage'));
            state.pollTimer = window.setTimeout(pollCurrent, POLL_INTERVAL_MS);
            await loadHistory();
        } catch (error) {
            bind(elements.lookupError, describe(error));
            elements.lookupError.hidden = false;
            if (error.field) elements.lookupForm.elements[error.field]?.focus();
        } finally {
            elements.submitLookup.disabled = false;
            bind(elements.submitLookup.querySelector('[data-action-text]'), message('lookup.create'));
        }
    }

    async function cancelCurrent() {
        if (!state.current) return;
        stopPolling();
        const version = state.pollVersion;
        elements.cancelTask.disabled = true;
        try {
            const data = await window.ToolSession.request(`/api/lookups/${encodeURIComponent(state.current.lookup_id)}/cancel`, { method: 'POST' });
            if (version !== state.pollVersion) return;
            state.current.status = data.status;
            showTaskBase(state.current);
            bind(elements.resultOutput, formatResult(data.result));
            await pollCurrent();
        } catch (error) {
            if (version !== state.pollVersion) return;
            toast(message('lookup.cancelError'), describe(error), true);
            elements.cancelTask.disabled = false;
            state.pollTimer = window.setTimeout(pollCurrent, POLL_INTERVAL_MS);
        }
    }

    function historyItem(item) {
        const article = document.createElement('button');
        article.type = 'button';
        article.className = 'history-item';
        const title = document.createElement('strong');
        title.textContent = `${serviceById(item.service)?.name || item.service} · ${item.case_reference}`;
        const date = document.createElement('span');
        bind(date, () => formatDate(item.created_at));
        const status = badge('lookup', item.status);
        status.classList.add('history-status');
        article.append(title, date, status, icon('chevron-right'));
        article.addEventListener('click', () => openHistoryLookup(item));
        return article;
    }

    function openHistoryLookup(item) {
        stopPolling();
        state.current = {
            charged_amount: item.charged_amount,
            lookup_id: item.id,
            reserved_amount: item.reserved_amount,
            service: item.service,
            status: item.status,
        };
        state.pollStartedAt = Date.now();
        showTaskBase(state.current);
        bind(elements.resultOutput, message('lookup.loadingSaved'));
        bind(elements.taskMessage, message('lookup.loadingResult'));
        pollCurrent();
        document.getElementById('taskCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    async function loadHistory() {
        try {
            const data = await window.ToolSession.request('/api/lookups?limit=8');
            if (!data.items.length) {
                const empty = document.createElement('p');
                empty.className = 'muted-copy';
                bind(empty, message('lookup.noHistory'));
                elements.historyList.replaceChildren(empty);
                return;
            }
            elements.historyList.replaceChildren(...data.items.map(historyItem));
        } catch (error) {
            const notice = document.createElement('p');
            notice.className = 'muted-copy';
            bind(notice, describe(error));
            elements.historyList.replaceChildren(notice);
        }
    }

    async function initialize() {
        await window.ToolSession.ready;
        await Promise.all([loadServices(), loadBalance()]);
        await loadHistory();
    }

    elements.serviceSelect.addEventListener('change', renderService);
    elements.lookupForm.addEventListener('submit', createLookup);
    elements.cancelTask.addEventListener('click', cancelCurrent);
    setBadge(elements.taskStatus, 'lookup', 'idle');
    elements.refreshBalance.addEventListener('click', loadBalance);
    elements.refreshHistory.addEventListener('click', loadHistory);
    window.addEventListener('beforeunload', stopPolling);
    initialize().catch((error) => toast(message('lookup.initializeError'), describe(error), true));
}());
