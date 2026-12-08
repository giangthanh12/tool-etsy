(function () {
    'use strict';

    const session = window.ToolSession;
    const { bind, date, decimal, describe, localError, message, number } = window.ToolI18n;
    const { badge, setAction, feedback } = window.ToolUi;
    const pageSize = 25;
    const dateOptions = { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Ho_Chi_Minh' };
    const rows = document.getElementById('transactionRows');
    const filter = document.getElementById('transactionFilter');
    const networkFilter = document.getElementById('transactionNetwork');
    const listRefresh = document.getElementById('refreshTransactions');
    const previous = document.getElementById('previousTransactions');
    const next = document.getElementById('nextTransactions');
    const pageText = document.getElementById('transactionPage');
    const listError = document.getElementById('transactionError');
    const reviewForm = document.getElementById('telegramReconcile');
    const reviewDeposit = document.getElementById('telegramDeposit');
    const reviewTransfer = document.getElementById('telegramTransfer');
    const reviewRefresh = document.getElementById('refreshTelegram');
    const reviewStatus = document.getElementById('telegramReconcileStatus');
    const explorer = document.getElementById('telegramExplorer');
    const credit = document.getElementById('creditTelegram');
    let page = 1;
    let requestVersion = 0;

    function amount(units) {
        if (units == null) return '—';
        const digits = String(units).padStart(19, '0');
        return decimal(digits.slice(0, -18) + '.' + digits.slice(-18).replace(/0+$/, '').padEnd(2, '0')) + ' USDT';
    }

    function transactionLink(base, hash) {
        return /^https:\/\/[a-z0-9.-]+$/i.test(base ?? '') && /^0x[0-9a-f]{64}$/i.test(hash ?? '')
            ? base + '/tx/' + hash : null;
    }

    function appendCell(row, value) {
        const cell = row.insertCell();
        bind(cell, value);
        return cell;
    }

    function transactionRow(order) {
        const row = document.createElement('tr');
        appendCell(row, order.id.slice(0, 8)).title = order.id;
        appendCell(row, '').append(badge('transaction', order.status));
        appendCell(row, order.customer_id);
        appendCell(row, order.network_name);
        appendCell(row, () => amount(order.expected_units));
        appendCell(row, () => amount(order.paid_units));
        appendCell(row, () => date(order.created_at * 1000, dateOptions));
        appendCell(row, () => date(order.expires_at * 1000, dateOptions));
        const hash = order.tx_hash ?? order.claim_hash;
        const url = transactionLink(order.explorer, hash);
        const cell = appendCell(row, '—');
        if (url) {
            const link = document.createElement('a');
            link.href = url;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.className = 'ui-button ui-icon-button';
            setAction(link, 'external-link', message('transactions.openTx', { hash }), true);
            const shortHash = document.createElement('span');
            shortHash.className = 'tx-hash';
            shortHash.textContent = hash.slice(0, 10) + '…';
            shortHash.title = hash;
            cell.replaceChildren(shortHash, link);
            cell.classList.add('tx-reference');
        }
        return row;
    }

    async function loadTransactions(targetPage = page) {
        const version = ++requestVersion;
        listRefresh.disabled = previous.disabled = next.disabled = true;
        listError.hidden = true;
        try {
            const query = new URLSearchParams({ status: filter.value, page: targetPage, limit: pageSize });
            if (networkFilter.value) query.set('chain', networkFilter.value);
            const data = await session.request('/api/admin/telegram/deposits?' + query);
            if (version !== requestVersion) return;
            page = data.page;
            const totalPages = Math.max(1, Math.ceil(data.total / data.limit));
            if (page > totalPages) return loadTransactions(totalPages);
            rows.replaceChildren(...data.items.map(transactionRow));
            if (!data.items.length) {
                appendCell(rows.insertRow(), message('transactions.none')).colSpan = 9;
            }
            bind(pageText, message('transactions.page', { page: () => number(data.page), pages: () => number(totalPages), count: () => number(data.total) }));
            previous.disabled = page <= 1;
            next.disabled = page >= totalPages;
        } catch (error) {
            if (version !== requestVersion) return;
            rows.replaceChildren();
            bind(pageText, '');
            bind(listError, describe(error));
            listError.hidden = false;
        } finally {
            if (version === requestVersion) listRefresh.disabled = false;
        }
    }

    function reviewMessage(message, error = false) {
        feedback(reviewStatus, message, error);
    }

    function syncExplorer() {
        const option = reviewTransfer.selectedOptions[0];
        const url = transactionLink(option?.dataset.explorer, reviewTransfer.value.split(':')[1]);
        explorer.hidden = !url;
        if (url) explorer.href = url;
        else explorer.removeAttribute('href');
    }

    function filterTransfers() {
        const chain = reviewDeposit.selectedOptions[0]?.dataset.chain;
        for (const option of reviewTransfer.options) {
            option.hidden = option.disabled = Boolean(option.value && chain && option.dataset.chain !== chain);
        }
        if (reviewTransfer.selectedOptions[0]?.disabled) reviewTransfer.value = '';
        syncExplorer();
    }

    async function loadReview() {
        reviewRefresh.disabled = credit.disabled = true;
        try {
            const { deposits, transfers } = await session.request('/api/admin/telegram/reconciliation');
            reviewDeposit.replaceChildren(bind(new Option('', ''), message('transactions.chooseOrder')));
            for (const order of deposits) {
                const claim = order.claim_hash ? ' · ' + order.claim_hash.slice(0, 12) + '…' : '';
                const option = bind(new Option('', order.id), () =>
                    [order.id.slice(0, 8), order.customer_id, order.network_name, amount(order.expected_units)].join(' · ') + claim);
                option.dataset.chain = order.chain_id;
                reviewDeposit.add(option);
            }
            reviewTransfer.replaceChildren(bind(new Option('', ''), message('transactions.chooseTransfer')));
            for (const transfer of transfers) {
                const option = bind(new Option('', transfer.chain_id + ':' + transfer.tx_hash + ':' + transfer.log_index), () =>
                    transfer.network_name + ' · ' + transfer.tx_hash.slice(0, 12) + '… #' + transfer.log_index + ' · ' + amount(transfer.units));
                option.dataset.explorer = transfer.explorer ?? '';
                option.dataset.chain = transfer.chain_id;
                reviewTransfer.add(option);
            }
            credit.disabled = !deposits.length || !transfers.length;
            filterTransfers();
        } catch (error) {
            reviewMessage(describe(error), true);
        } finally {
            reviewRefresh.disabled = false;
        }
    }

    reviewForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (credit.disabled) return;
        credit.disabled = reviewRefresh.disabled = true;
        try {
            const [chain, txHash, index] = reviewTransfer.value.split(':');
            await session.request('/api/admin/telegram/deposits/' + encodeURIComponent(reviewDeposit.value) + '/reconcile', {
                method: 'POST', body: { chainId: Number(chain), txHash, logIndex: Number(index) },
            });
            reviewForm.reset();
            reviewMessage(message('transactions.creditDone'));
            await Promise.all([loadTransactions(), loadReview()]);
        } catch (error) {
            reviewMessage(describe(error), true);
        } finally {
            reviewRefresh.disabled = false;
            credit.disabled = reviewDeposit.options.length < 2 || reviewTransfer.options.length < 2;
        }
    });

    filter.addEventListener('change', () => loadTransactions(1));
    networkFilter.addEventListener('change', () => loadTransactions(1));
    listRefresh.addEventListener('click', () => loadTransactions());
    previous.addEventListener('click', () => loadTransactions(page - 1));
    next.addEventListener('click', () => loadTransactions(page + 1));
    reviewRefresh.addEventListener('click', loadReview);
    reviewDeposit.addEventListener('change', filterTransfers);
    reviewTransfer.addEventListener('change', syncExplorer);
    async function loadNetworks() {
        const config = await session.request('/api/admin/telegram/settings');
        if (!Array.isArray(config?.networks)) {
            throw localError('admin.networksUnavailable');
        }
        for (const network of config.networks) {
            networkFilter.add(new Option(network.name, network.chainId));
        }
    }
    session.ready.then(() => Promise.all([loadTransactions(1), loadReview(), loadNetworks()])).catch((error) => {
        bind(listError, describe(error));
        listError.hidden = false;
    });
}());
