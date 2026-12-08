(function () {
    'use strict';

    const session = window.ToolSession;
    const { bind, describe, localError, message } = window.ToolI18n;
    const settingsForm = document.getElementById('telegramSettings');
    const settingsStatus = document.getElementById('telegramSettingsStatus');
    const save = document.getElementById('saveTelegram');
    const prices = new Map();
    const networkFields = new Map();

    const { feedback, setBadge } = window.ToolUi;

    async function loadSettings() {
        const [config, { services }] = await Promise.all([
            session.request('/api/admin/telegram/settings'),
            session.request('/api/lookup/services'),
        ]);
        renderNetworks(config?.networks);
        const wrapper = document.getElementById('telegramPrices');
        for (const service of services) {
            const label = document.createElement('label');
            label.textContent = service.name;
            const input = document.createElement('input');
            input.inputMode = 'decimal';
            bind(input, message('admin.serviceClosed'), 'placeholder');
            input.value = config.prices?.[service.id] ? (config.prices[service.id] / 100).toFixed(2) : '';
            label.append(input);
            wrapper.append(label);
            prices.set(service.id, input);
        }
        save.disabled = false;
    }

    function renderNetworks(networks) {
        if (!Array.isArray(networks)) {
            throw localError('admin.networksUnavailable');
        }
        const wrapper = document.getElementById('telegramNetworks');
        wrapper.replaceChildren();
        networkFields.clear();
        for (const network of networks) {
            const box = document.createElement('fieldset');
            box.className = 'telegram-network';
            const title = document.createElement('legend');
            title.textContent = network.name + ' (' + network.standard + ')';
            const walletLabel = document.createElement('label');
            walletLabel.append(bind(document.createElement('span'), message('admin.receivingAddress')));
            const wallet = document.createElement('input');
            wallet.maxLength = 42;
            wallet.placeholder = '0x…';
            wallet.spellcheck = false;
            wallet.autocomplete = 'off';
            wallet.value = network.recipient ?? '';
            walletLabel.append(wallet);

            const toggleLabel = document.createElement('label');
            toggleLabel.className = 'telegram-checkbox';
            const enabled = document.createElement('input');
            enabled.type = 'checkbox';
            enabled.checked = network.enabled;
            toggleLabel.append(enabled, bind(document.createElement('span'), message('admin.allowDeposit')));
            const networkStatus = document.createElement('span');
            setBadge(networkStatus, 'network', network.recipient ? (network.enabled ? 'enabled' : 'disabled') : 'unset');

            const contract = document.createElement('small');
            contract.className = 'telegram-contract';
            bind(contract, message('admin.contract', { contract: network.tokenContract }));
            box.append(title, networkStatus, walletLabel, toggleLabel, contract);
            if (network.recipient) {
                const preview = document.createElement('img');
                preview.className = 'telegram-qr-preview';
                preview.width = preview.height = 120;
                bind(preview, message('admin.qrAlt', { network: network.name }), 'alt');
                preview.src = '/api/admin/telegram/networks/' + network.chainId + '/qr?v=' + Date.now();
                box.append(preview);
            }
            networkFields.set(network.chainId, { wallet, enabled });
            wrapper.append(box);
        }
    }

    settingsForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (save.disabled) return;
        save.disabled = true;
        try {
            const saved = await session.request('/api/admin/telegram/settings', {
                method: 'PUT',
                body: {
                    networks: [...networkFields].map(([chainId, field]) => ({
                        chainId, recipient: field.wallet.value.trim(), enabled: field.enabled.checked,
                    })),
                    prices: Object.fromEntries([...prices].map(([id, input]) => [id, input.value.trim()])),
                },
            });
            renderNetworks(saved?.networks);
            feedback(settingsStatus, message('admin.saved'));
        } catch (error) {
            feedback(settingsStatus, describe(error), true);
        } finally {
            save.disabled = false;
        }
    });

    session.ready.then(loadSettings).catch((error) => feedback(settingsStatus, describe(error), true));
}());
