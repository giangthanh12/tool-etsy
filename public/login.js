(function () {
    'use strict';

    const { apiError, bind, describe, message } = window.ToolI18n;
    const form = document.getElementById('loginForm');
    const button = document.getElementById('loginButton');
    const errorBox = document.getElementById('formError');

    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        errorBox.hidden = true;
        if (!form.reportValidity()) return;

        button.disabled = true;
        bind(button.querySelector('[data-action-text]'), message('login.loggingIn'));
        try {
            const response = await fetch('/api/auth/login', {
                body: JSON.stringify({
                    password: form.elements.password.value,
                    username: form.elements.username.value.trim(),
                }),
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json' },
                method: 'POST',
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw apiError(data.error, response.status);
            form.reset();
            window.location.replace('/');
        } catch (error) {
            bind(errorBox, describe(error));
            errorBox.hidden = false;
            form.elements.password.value = '';
            form.elements.password.focus();
        } finally {
            button.disabled = false;
            bind(button.querySelector('[data-action-text]'), message('login.submit'));
        }
    });
}());
