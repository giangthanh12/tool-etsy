(function () {
    'use strict';

    const { bind, message, mountPicker } = window.ToolI18n;
    const svg = 'http://www.w3.org/2000/svg';
    const statusGroups = {
        image: { ready: ['common.ready', 'neutral', 'check'], processing: ['capture.exporting', 'progress'], done: ['capture.exported', 'success'], error: ['capture.exportError', 'error'] },
        lookup: { idle: ['common.ready', 'neutral', 'check'], queued: ['common.waiting', 'waiting'], processing: ['lookup.processing', 'progress'], done: ['common.done', 'success'],
            failed: ['common.failed', 'error'], canceled: ['common.canceled', 'neutral', 'x'], timeout: ['lookup.timeout', 'waiting'] },
        customer: { active: ['customers.active', 'success'], inactive: ['customers.inactive', 'neutral'] },
        transaction: { pending: ['common.waiting', 'waiting'], review: ['transactions.review', 'waiting'], paid: ['transactions.credited', 'success'], expired: ['transactions.expired', 'neutral', 'clock-3'] },
        network: { enabled: ['admin.networkEnabled', 'success'], disabled: ['admin.networkDisabled', 'neutral'], unset: ['admin.networkUnset', 'waiting'] },
        audit: { success: ['common.success', 'success'], done: ['common.done', 'success'], denied: ['common.denied', 'error'],
            failed: ['common.failed', 'error'], canceled: ['common.canceled', 'neutral'] },
    };
    const statusIcons = { neutral: 'pause', progress: 'loader-circle', waiting: 'clock-3', success: 'circle-check', error: 'circle-alert', unknown: 'circle-help' };

    function icon(name) {
        const element = document.createElementNS(svg, 'svg');
        element.setAttribute('class', 'ui-icon');
        element.setAttribute('aria-hidden', 'true');
        const symbol = document.createElementNS(svg, 'use');
        symbol.setAttribute('href', '/assets/icons.svg#' + name);
        element.append(symbol);
        return element;
    }

    function setBadge(element, group, state) {
        const groupStates = statusGroups[group];
        const [label, tone, glyph] = Object.hasOwn(groupStates, state) ? groupStates[state] : ['common.unknown', 'unknown'];
        if (element.dataset.status === state && element.dataset.tone === tone) return;
        element.classList.add('ui-badge');
        element.dataset.tone = tone;
        element.dataset.status = state;
        element.removeAttribute('data-l10n');
        element.replaceChildren(icon(glyph || statusIcons[tone]), bind(document.createElement('span'), message(label)));
    }

    function badge(group, state) {
        const element = document.createElement('span');
        setBadge(element, group, state);
        return element;
    }

    function setAction(element, name, label, iconOnly = false) {
        element.replaceChildren(icon(name));
        if (iconOnly) {
            bind(element, label, 'aria-label');
            bind(element, label, 'title');
        } else {
            const text = document.createElement('span');
            text.dataset.actionText = '';
            bind(text, label);
            element.append(text);
        }
    }

    function feedback(element, message = '', error = false) {
        element.classList.toggle('error', error);
        if (!message) return element.replaceChildren();
        element.replaceChildren(icon(error ? 'circle-alert' : 'circle-check'), bind(document.createElement('span'), message));
    }

    function toast(region, title, message, error = false) {
        const item = document.createElement('div');
        item.className = error ? 'toast error' : 'toast';
        const body = document.createElement('div');
        const heading = document.createElement('strong');
        const description = document.createElement('span');
        bind(heading, title);
        bind(description, message);
        body.append(heading, description);
        item.append(icon(error ? 'circle-alert' : 'circle-check'), body);
        region.append(item);
        window.setTimeout(() => item.remove(), 5000);
    }

    function initializeTabs(list) {
        const tabs = [...list.querySelectorAll('[role="tab"]')];
        function select(active, focus = false) {
            for (const tab of tabs) {
                tab.setAttribute('aria-selected', String(tab === active));
                tab.tabIndex = tab === active ? 0 : -1;
                document.getElementById(tab.getAttribute('aria-controls')).hidden = tab !== active;
            }
            if (focus) active.focus();
        }
        for (const [index, tab] of tabs.entries()) {
            tab.addEventListener('click', () => select(tab));
            tab.addEventListener('keydown', (event) => {
                const target = { ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index + tabs.length - 1) % tabs.length,
                    Home: 0, End: tabs.length - 1 }[event.key];
                if (target === undefined) return;
                event.preventDefault();
                select(tabs[target], true);
            });
        }
    }

    function initializeTooltips() {
        const tooltip = document.createElement('div');
        tooltip.className = 'ui-tooltip';
        tooltip.hidden = true;
        tooltip.setAttribute('aria-hidden', 'true');
        document.body.append(tooltip);
        let current;

        function show(event) {
            const target = event.target.closest?.('.ui-icon-button');
            const label = target?.dataset.tooltip || target?.getAttribute('title');
            if (!label || target.disabled || current === target) return;
            target.dataset.tooltip = label;
            target.removeAttribute('title');
            current = target;
            tooltip.textContent = label;
            tooltip.hidden = false;
            const anchor = target.getBoundingClientRect();
            const width = tooltip.offsetWidth;
            const left = Math.min(Math.max(8, anchor.left + (anchor.width - width) / 2), innerWidth - width - 8);
            const top = anchor.top > tooltip.offsetHeight + 12 ? anchor.top - tooltip.offsetHeight - 7 : anchor.bottom + 7;
            tooltip.style.left = left + 'px';
            tooltip.style.top = top + 'px';
        }

        function hide() {
            current = null;
            tooltip.hidden = true;
        }

        function leave(event) {
            if (current?.contains(event.target) && !(event.relatedTarget instanceof Node && current.contains(event.relatedTarget))) hide();
        }

        document.addEventListener('pointerover', show);
        document.addEventListener('pointerout', leave);
        document.addEventListener('focusin', show);
        document.addEventListener('focusout', leave);
        document.addEventListener('click', hide);
        document.addEventListener('keydown', (event) => { if (event.key === 'Escape') hide(); });
        document.addEventListener('tool-language-change', hide);
        window.addEventListener('resize', hide);
        window.addEventListener('scroll', hide, true);
    }

    function confirmAction(title, description) {
        const dialog = document.createElement('dialog');
        dialog.className = 'panel ui-confirm';
        dialog.setAttribute('aria-labelledby', 'uiConfirmTitle');
        const heading = bind(document.createElement('h2'), title);
        heading.id = 'uiConfirmTitle';
        const header = document.createElement('div');
        header.className = 'dialog-heading';
        const languageSlot = document.createElement('div');
        languageSlot.className = 'language-slot';
        mountPicker(languageSlot);
        header.append(heading, languageSlot);
        const content = bind(document.createElement('p'), description);
        const form = document.createElement('form');
        form.method = 'dialog';
        for (const [value, name, label, variant] of [
            ['no', 'x', 'common.cancel', 'ui-secondary'], ['yes', 'check', 'common.confirm', 'ui-primary'],
        ]) {
            const button = document.createElement('button');
            button.type = 'submit';
            button.value = value;
            button.className = 'ui-button ' + variant;
            setAction(button, name, message(label));
            if (value === 'no') button.autofocus = true;
            form.append(button);
        }
        dialog.append(header, content, form);
        document.body.append(dialog);
        return new Promise((resolve) => {
            dialog.addEventListener('close', () => {
                dialog.remove();
                resolve(dialog.returnValue === 'yes');
            }, { once: true });
            dialog.showModal();
        });
    }

    for (const list of document.querySelectorAll('[data-ui-tabs]')) initializeTabs(list);
    initializeTooltips();
    window.ToolUi = { icon, setBadge, badge, setAction, feedback, toast, confirmAction };
}());
