(function () {
    'use strict';

    const session = window.ToolSession;
    const { badge, icon, setAction, feedback, confirmAction } = window.ToolUi;
    const { bind, date: formatDate, decimal, describe, message, number } = window.ToolI18n;
    const base = '/api/admin/telegram/customers';
    const byId = (id) => document.getElementById(id);
    const filters = byId('customerFilters');
    const previous = byId('previousCustomers');
    const next = byId('nextCustomers');
    const reload = byId('reloadCustomers');
    const detail = byId('customerDetail');
    const detailTitle = byId('customerDetailTitle');
    const detailBody = byId('customerDetailBody');
    const openCredit = byId('openCustomerCredit');
    const changeStatus = byId('changeCustomerStatus');
    const actionStatus = byId('customerActionStatus');
    const dialog = byId('customerCreditDialog');
    const creditForm = byId('customerCreditForm');
    const confirmation = byId('customerCreditConfirm');
    const creditStatus = byId('customerCreditStatus');
    const confirmCredit = byId('confirmCustomerCredit');
    const editCredit = byId('editCustomerCredit');
    const dateOptions = { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Ho_Chi_Minh' };
    const historyNames = { deposit: 'customers.deposit', lookup: 'customers.charge', manual_credit: 'customers.manualCredit' };
    let page = 1;
    let query = new URLSearchParams();
    let selected;
    let listVersion = 0;
    let detailVersion = 0;
    let trigger;
    let busy = false;
    let creditAttempt;

    const usdt = (amount) => decimal(amount) + ' USDT';
    const date = (seconds) => seconds == null ? '—' : formatDate(seconds * 1000, dateOptions);
    const customerName = (customer) => customer.displayName || (customer.username ? '@' + customer.username : customer.id);
    const pathFor = (id) => base + '/' + encodeURIComponent(id);

    function showError(id, error) {
        const element = byId(id);
        bind(element, error ? describe(error) : '');
        element.hidden = !error;
    }

    function appendCell(row, text) {
        const cell = row.insertCell();
        if (text instanceof Node) cell.append(text);
        else bind(cell, text);
        return cell;
    }

    function emptyRow(body, columns, text) {
        appendCell(body.insertRow(), text).colSpan = columns;
    }

    function renderCustomers(items) {
        const rows = byId('customerRows');
        rows.replaceChildren();
        for (const customer of items) {
            const row = rows.insertRow();
            const link = document.createElement('button');
            link.type = 'button';
            link.className = 'customer-link';
            const identity = document.createElement('span');
            identity.textContent = customerName(customer);
            if (customer.displayName && customer.username) {
                const username = document.createElement('small');
                username.textContent = '@' + customer.username;
                identity.append(username);
            }
            link.append(identity, icon('chevron-right'));
            link.addEventListener('click', () => {
                if (busy) return;
                trigger = link;
                selected = null;
                detail.hidden = false;
                detailBody.hidden = true;
                bind(detailTitle, message('customers.loadingDetails'));
                detailTitle.focus();
                detail.scrollIntoView({ block: 'nearest' });
                feedback(actionStatus);
                loadDetails(customer.id);
            });
            row.insertCell().append(link);
            appendCell(row, customer.id);
            appendCell(row, badge('customer', customer.status));
            appendCell(row, () => usdt(customer.availableBalance));
            appendCell(row, () => usdt(customer.held));
            appendCell(row, () => date(customer.lastSeenAt));
        }
        if (!items.length) emptyRow(rows, 6, message('customers.empty'));
    }

    async function loadList(targetPage = page) {
        const version = ++listVersion;
        previous.disabled = next.disabled = reload.disabled = true;
        showError('customerListError');
        try {
            const params = new URLSearchParams(query);
            params.set('page', targetPage);
            const result = await session.request(base + '?' + params);
            if (version !== listVersion) return;
            const pages = Math.max(1, Math.ceil(result.total / result.limit));
            if (targetPage > pages) return loadList(pages);
            page = result.page;
            renderCustomers(result.items);
            bind(byId('customerPage'), message('customers.page', { page: () => number(result.page), pages: () => number(pages), count: () => number(result.total) }));
            previous.disabled = page <= 1;
            next.disabled = page >= pages;
        } catch (error) {
            if (version === listVersion) showError('customerListError', error);
        } finally {
            if (version === listVersion) reload.disabled = false;
        }
    }

    function renderCustomer(customer) {
        selected = customer;
        bind(detailTitle, customerName(customer));
        const summary = byId('customerSummary');
        summary.replaceChildren();
        for (const [label, value] of [
            [null, customer.id], ['customers.username', customer.username ? '@' + customer.username : '—'],
            ['common.status', badge('customer', customer.status)], ['customers.total', () => usdt(customer.balance)],
            ['customers.available', () => usdt(customer.availableBalance)], ['customers.held', () => usdt(customer.held)],
            ['customers.lastSeen', () => date(customer.lastSeenAt)],
        ]) {
            const group = document.createElement('div');
            const term = document.createElement('dt');
            const description = document.createElement('dd');
            bind(term, label ? message(label) : 'Telegram ID');
            if (value instanceof Node) description.append(value);
            else bind(description, value);
            group.append(term, description);
            summary.append(group);
        }
        const isActive = customer.status === 'active';
        setAction(changeStatus, isActive ? 'pause' : 'play', message(isActive ? 'customers.inactive' : 'customers.activate'));
        detailBody.hidden = false;
    }

    async function loadDetails(id) {
        const version = ++detailVersion;
        showError('customerDetailError');
        try {
            const result = await session.request(pathFor(id));
            if (version !== detailVersion) return;
            renderCustomer(result.customer);
            const history = byId('customerHistory');
            history.replaceChildren();
            for (const entry of result.history) {
                const item = document.createElement('li');
                const header = document.createElement('div');
                const description = document.createElement('strong');
                const amount = document.createElement('strong');
                const metadata = document.createElement('small');
                bind(description, message(historyNames[entry.kind] ?? 'common.unknown'));
                bind(amount, () => (entry.amount.startsWith('-') ? '' : '+') + usdt(entry.amount));
                bind(metadata, () => [date(entry.createdAt), entry.actor].filter(Boolean).join(' · '));
                header.append(description, amount);
                item.append(header, metadata);
                if (entry.reason) {
                    const reason = document.createElement('p');
                    reason.textContent = entry.reason;
                    item.append(reason);
                }
                history.append(item);
            }
            if (!result.history.length) {
                const item = document.createElement('li');
                bind(item, message('customers.noHistory'));
                history.append(item);
            }
        } catch (error) {
            if (version !== detailVersion) return;
            if (!selected) bind(detailTitle, message('customers.details'));
            showError('customerDetailError', error);
        }
    }

    function setBusy(value) {
        busy = value;
        for (const button of [openCredit, changeStatus, confirmCredit, editCredit, byId('closeCustomer')]) button.disabled = value;
    }

    filters.addEventListener('submit', (event) => {
        event.preventDefault();
        query = new URLSearchParams({ q: byId('customerQuery').value.trim(), status: byId('customerStatusFilter').value });
        loadList(1);
    });
    byId('customerStatusFilter').addEventListener('change', () => filters.requestSubmit());
    reload.addEventListener('click', () => loadList());
    previous.addEventListener('click', () => loadList(page - 1));
    next.addEventListener('click', () => loadList(page + 1));
    byId('closeCustomer').addEventListener('click', () => {
        ++detailVersion;
        detail.hidden = true;
        selected = null;
        (trigger?.isConnected ? trigger : reload).focus();
    });

    changeStatus.addEventListener('click', async () => {
        if (busy || !selected) return;
        const { id, status } = selected;
        const nextStatus = status === 'active' ? 'inactive' : 'active';
        const newLabel = message(nextStatus === 'active' ? 'customers.active' : 'customers.inactive');
        const confirmed = await confirmAction(message('common.confirm'), message('customers.confirmStatus', {
            name: customerName(selected), id, status: newLabel,
        }));
        if (!confirmed || busy || selected?.id !== id) return;
        setBusy(true);
        try {
            const result = await session.request(pathFor(id) + '/status', { method: 'PATCH', body: { status: nextStatus } });
            renderCustomer(result.customer);
            feedback(actionStatus, message('customers.updated', { status: newLabel }));
            await loadList();
        } catch (error) {
            feedback(actionStatus, describe(error), true);
        } finally {
            setBusy(false);
        }
    });

    function showCreditFields() {
        creditForm.hidden = false;
        confirmation.hidden = true;
        feedback(creditStatus);
    }

    openCredit.addEventListener('click', () => {
        if (busy || !selected) return;
        byId('customerCreditTarget').textContent = customerName(selected) + ' · Telegram ID ' + selected.id;
        creditForm.reset();
        if (creditAttempt?.id === selected.id) {
            byId('customerCreditAmount').value = creditAttempt.amount;
            byId('customerCreditReason').value = creditAttempt.reason;
        }
        showCreditFields();
        dialog.showModal();
        byId('customerCreditAmount').focus();
    });
    byId('cancelCustomerCredit').addEventListener('click', () => dialog.close());
    dialog.addEventListener('cancel', (event) => {
        if (busy) event.preventDefault();
    });
    editCredit.addEventListener('click', () => {
        showCreditFields();
        byId('customerCreditAmount').focus();
    });

    creditForm.addEventListener('submit', (event) => {
        event.preventDefault();
        const parts = /^(\d{1,37})(?:[.,](\d{1,2}))?$/.exec(byId('customerCreditAmount').value.trim());
        const reason = byId('customerCreditReason').value.trim();
        if (!parts || !/[1-9]/.test(parts[0])) {
            feedback(creditStatus, message('errors.creditAmount'), true);
            return;
        }
        if (!reason) {
            feedback(creditStatus, message('customers.requireReason'), true);
            return;
        }
        const id = selected.id;
        const amount = parts[1].replace(/^0+(?=\d)/, '') + '.' + (parts[2] ?? '').padEnd(2, '0');
        if (creditAttempt?.id !== id || creditAttempt.amount !== amount || creditAttempt.reason !== reason) {
            creditAttempt = { id, amount, reason, requestId: crypto.randomUUID() };
        }
        bind(byId('customerCreditPreview'), message('customers.preview', { amount: () => usdt(amount), reason }));
        creditForm.hidden = true;
        confirmation.hidden = false;
        feedback(creditStatus);
        confirmCredit.focus();
    });

    confirmCredit.addEventListener('click', async () => {
        if (busy || !creditAttempt || selected?.id !== creditAttempt.id) return;
        const { id, ...body } = creditAttempt;
        setBusy(true);
        feedback(creditStatus, message('customers.crediting'));
        try {
            const result = await session.request(pathFor(id) + '/credits', { method: 'POST', body });
            creditAttempt = null;
            dialog.close();
            renderCustomer(result.customer);
            feedback(actionStatus, message('customers.credited', { amount: () => usdt(body.amount) }));
            await Promise.all([loadList(), loadDetails(id)]);
        } catch (error) {
            feedback(creditStatus, describe(error), true);
        } finally {
            setBusy(false);
        }
    });

    session.ready.then(() => loadList(1)).catch((error) => showError('customerListError', error));
}());
