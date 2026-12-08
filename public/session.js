(function () {
    'use strict';

    const { apiError, bind, localError, message } = window.ToolI18n;
    const state = { csrfToken: '', user: null };

    async function request(path, options = {}) {
        const method = String(options.method || 'GET').toUpperCase();
        const headers = new Headers(options.headers || {});
        let body = options.body;

        if (body && typeof body !== 'string') {
            headers.set('Content-Type', 'application/json');
            body = JSON.stringify(body);
        }
        if (!['GET', 'HEAD'].includes(method) && state.csrfToken) {
            headers.set('X-CSRF-Token', state.csrfToken);
        }

        const response = await fetch(path, {
            ...options,
            body,
            credentials: 'same-origin',
            headers,
            method,
        });
        const data = await response.json().catch(() => ({}));

        if (response.status === 401 && !options.allowUnauthorized) {
            window.location.replace('/login');
            throw localError('errors.sessionExpired');
        }
        if (!response.ok) throw apiError(data.error, response.status);
        return data;
    }

    function renderUser() {
        if (!state.user) return;
        document.querySelectorAll('[data-user-name]').forEach((element) => { element.textContent = state.user.username; });
        document.querySelectorAll('[data-user-role]').forEach((element) => {
            bind(element, message(state.user.role === 'admin' ? 'admin.adminRole' : 'app.operations'));
        });
        document.querySelectorAll('[data-user-initial]').forEach((element) => {
            element.textContent = state.user.username.slice(0, 1).toUpperCase();
        });
        document.documentElement.dataset.userRole = state.user.role;
        document.querySelectorAll('[data-admin-only]').forEach((element) => {
            element.hidden = state.user.role !== 'admin';
        });
    }

    function initializeSidebar() {
        const sidebar = document.getElementById('sidebar');
        const overlay = document.getElementById('sidebarOverlay');
        const menuButton = document.getElementById('menuButton');
        const closeButton = document.getElementById('sidebarClose');
        if (!sidebar || !overlay || !menuButton || !closeButton) return;
        const mobile = window.matchMedia('(max-width: 860px)');
        const content = document.querySelector('main');

        function toggle(open, moveFocus = true) {
            sidebar.classList.toggle('open', open);
            overlay.classList.toggle('visible', open);
            menuButton.setAttribute('aria-expanded', String(open));
            sidebar.inert = mobile.matches && !open;
            content.inert = open;
            document.body.style.overflow = open ? 'hidden' : '';
            if (moveFocus) (open ? closeButton : menuButton).focus();
        }

        toggle(false, false);
        mobile.addEventListener('change', () => toggle(false, false));
        menuButton.addEventListener('click', () => toggle(true));
        closeButton.addEventListener('click', () => toggle(false));
        overlay.addEventListener('click', () => toggle(false));
        document.addEventListener('keydown', (event) => {
            if (!sidebar.classList.contains('open')) return;
            if (event.key === 'Escape') toggle(false);
            if (event.key === 'Tab') {
                const controls = [...sidebar.querySelectorAll('a[href], button')].filter((element) => !element.hidden && !element.disabled);
                const first = controls[0];
                const last = controls.at(-1);
                if (event.shiftKey && document.activeElement === first || !event.shiftKey && document.activeElement === last) {
                    event.preventDefault();
                    (event.shiftKey ? last : first).focus();
                }
            }
        });
    }

    initializeSidebar();

    const ready = request('/api/auth/me', { allowUnauthorized: true })
        .then((data) => {
            state.csrfToken = data.csrf_token;
            state.user = data.user;
            renderUser();
            return data.user;
        })
        .catch((error) => {
            if (error.status === 401) window.location.replace('/login');
            throw error;
        });

    document.addEventListener('click', async (event) => {
        const button = event.target.closest('[data-logout]');
        if (!button) return;
        button.disabled = true;
        try {
            await request('/api/auth/logout', { method: 'POST' });
        } catch (error) {
            // The session is cleared locally even if the network response is interrupted.
        }
        state.csrfToken = '';
        state.user = null;
        window.location.replace('/login');
    });

    window.ToolSession = {
        get user() { return state.user; },
        ready,
        request,
    };
}());
