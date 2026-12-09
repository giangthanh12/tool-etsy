(function () {
    'use strict';

    const messages = window.ToolMessages;
    const storageKey = 'tool-etsy-language';
    const supported = { vi: 'vi-VN', en: 'en-US' };
    const bindings = new WeakMap();
    const messageToken = Symbol('translation');
    const attributes = ['aria-label', 'title', 'placeholder', 'content'];
    const selector = ['[data-l10n]', '[data-l10n-bound]', ...attributes.map((name) => '[data-l10n-' + name + ']')].join(',');
    let language = 'vi';

    function normalize(value) {
        return Object.hasOwn(supported, value) ? value : 'vi';
    }

    try { language = normalize(window.localStorage.getItem(storageKey)); } catch { /* Use Vietnamese when storage is unavailable. */ }

    function has(key) { return Object.hasOwn(messages, key); }
    function message(key, params = {}) { return { [messageToken]: true, key, params }; }
    function dynamic(value) { return typeof value === 'function' || value?.[messageToken] === true; }

    function text(key, params = {}) {
        const translation = has(key) ? messages[key][language === 'vi' ? 0 : 1] : messages['common.unknown'][language === 'vi' ? 0 : 1];
        return translation.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, name) => render(params[name]));
    }

    function render(value) {
        if (typeof value === 'function') return render(value());
        if (value?.[messageToken]) return text(value.key, value.params);
        return value == null ? '' : String(value);
    }

    function write(node, attr, value) {
        const current = render(value);
        if (attr === 'text') {
            if (node.textContent !== current) node.textContent = current;
        } else {
            if (attr === 'title' && node.classList.contains('ui-icon-button')) node.dataset.tooltip = current;
            node.setAttribute(attr, current);
        }
    }

    function bind(node, value, attr = 'text') {
        node.removeAttribute(attr === 'text' ? 'data-l10n' : 'data-l10n-' + attr);
        let fields = bindings.get(node);
        if (dynamic(value) && !fields) {
            fields = new Map();
            bindings.set(node, fields);
            node.setAttribute('data-l10n-bound', '');
        }
        if (dynamic(value)) fields.set(attr, value);
        else if (fields) {
            fields.delete(attr);
            if (fields.size === 0) {
                bindings.delete(node);
                node.removeAttribute('data-l10n-bound');
            }
        }
        write(node, attr, value);
        return node;
    }

    function number(value, options) {
        return new Intl.NumberFormat(supported[language], options).format(value);
    }

    function decimal(value, minimum = 0) {
        const source = String(value);
        const parts = /^(-?)(\d+)(?:\.(\d+))?$/.exec(source);
        if (!parts) return source;
        const fractional = (parts[3] ?? '').padEnd(minimum, '0');
        const separator = language === 'vi' ? ',' : '.';
        return parts[1] + number(BigInt(parts[2])) + (fractional ? separator + fractional : '');
    }

    function date(value, options) {
        return new Date(value).toLocaleString(supported[language], options);
    }

    function labelForField(field) {
        return message(has('fields.' + field) ? 'fields.' + field : 'fields.generic');
    }

    function errorMessage(payload) {
        const key = payload?.message_key;
        if (has(key)) {
            const params = { ...payload.message_params, field: labelForField(payload.field) };
            if (has(params.errorKey)) params.error = message(params.errorKey);
            return message(key, params);
        }
        const code = payload?.code;
        const codeKey = 'errors.codes.' + code;
        if (has(codeKey)) return message(codeKey);
        if (code === 'UPSTREAM_401' || code === 'UPSTREAM_403') return message('errors.upstreamAuth');
        if (code === 'UPSTREAM_402') return message('errors.codes.INSUFFICIENT_BALANCE');
        if (code === 'UPSTREAM_422') return message('errors.upstreamRejected');
        if (code === 'UPSTREAM_429') return message('errors.upstreamRate');
        if (/^UPSTREAM_5\d{2}$/.test(code ?? '')) return message('errors.upstreamFailure');
        return () => language === 'vi' && payload?.message ? payload.message : text('errors.generic');
    }

    function apiError(payload, status) {
        const localized = errorMessage(payload);
        return Object.assign(new Error(render(localized)), {
            localized, status, code: payload?.code || 'REQUEST_FAILED', field: payload?.field || null,
        });
    }

    function localError(key, params) {
        const localized = message(key, params);
        return Object.assign(new Error(render(localized)), { localized });
    }

    function describe(error, fallback) {
        return error?.localized ?? message(fallback ?? (error instanceof TypeError ? 'errors.connection' : 'errors.generic'));
    }

    function localizeInvalid(control) {
        if (!control.validity || !control.setCustomValidity) return;
        if (control.hasAttribute('data-l10n-invalid')) {
            control.setCustomValidity('');
            control.removeAttribute('data-l10n-invalid');
        }
        const validity = control.validity;
        // Application-supplied validity should not be overwritten.
        if (validity.valid || validity.customError) return;
        const key = validity.valueMissing ? 'validation.required'
            : validity.tooShort ? 'validation.tooShort' : validity.tooLong ? 'validation.tooLong' : 'validation.format';
        control.setCustomValidity(text(key, { length: validity.tooShort ? control.minLength : control.maxLength }));
        control.setAttribute('data-l10n-invalid', '');
    }

    function apply() {
        document.documentElement.lang = language;
        for (const node of document.querySelectorAll(selector)) {
            if (node.dataset.l10n) write(node, 'text', message(node.dataset.l10n));
            for (const attr of attributes) {
                const key = node.getAttribute('data-l10n-' + attr);
                if (key) write(node, attr, message(key));
            }
            for (const [attr, value] of bindings.get(node) ?? []) write(node, attr, value);
        }
        for (const control of document.querySelectorAll('[data-l10n-invalid]')) localizeInvalid(control);
        for (const picker of document.querySelectorAll('[data-language-picker]')) picker.value = language;
        document.dispatchEvent(new Event('tool-language-change'));
    }

    function change(value, save) {
        language = normalize(value);
        if (save) {
            try { window.localStorage.setItem(storageKey, language); } catch { /* Keep the active choice for this page. */ }
        }
        apply();
    }

    function mountPicker(slot) {
        const picker = document.createElement('select');
        picker.className = 'language-picker';
        picker.setAttribute('data-language-picker', '');
        bind(picker, message('app.language'), 'aria-label');
        for (const [code, label] of [['vi', 'Tiếng Việt'], ['en', 'English']]) {
            const option = new Option(label, code);
            option.lang = code;
            picker.add(option);
        }
        picker.value = language;
        picker.addEventListener('change', () => change(picker.value, true));
        slot.append(picker);
    }

    for (const slot of document.querySelectorAll('[data-language-slot]')) mountPicker(slot);
    document.addEventListener('invalid', (event) => localizeInvalid(event.target), true);
    document.addEventListener('input', (event) => {
        if (!event.target.hasAttribute('data-l10n-invalid')) return;
        event.target.setCustomValidity('');
        event.target.removeAttribute('data-l10n-invalid');
    }, true);
    document.addEventListener('reset', (event) => {
        for (const control of event.target.querySelectorAll('[data-l10n-invalid]')) {
            control.setCustomValidity('');
            control.removeAttribute('data-l10n-invalid');
        }
    }, true);
    window.addEventListener('storage', (event) => {
        if (event.key === storageKey || event.key === null) change(event.newValue, false);
    });

    window.ToolI18n = { has, text, message, bind, number, decimal, date, apiError, localError, describe, mountPicker };
    apply();
}());
