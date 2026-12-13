/* Pause admin polling after authentication expires; never loop login dialogs. */
(() => {
    'use strict';
    let unauthorized = null;
    window.adminFetch = async (...args) => {
        if (unauthorized) return unauthorized.clone();
        const response = await fetch(...args);
        if (response.status === 401) {
            unauthorized = response.clone();
            if (!document.getElementById('admin-sign-in')) {
                const banner = document.createElement('div');
                banner.id = 'admin-sign-in';
                banner.setAttribute('role', 'alert');
                banner.style.cssText = 'position:sticky;top:0;z-index:1000;padding:16px;background:#563b08;color:white;border:1px solid #ffc107;border-radius:8px;margin-bottom:16px';
                banner.append(document.createTextNode('Please sign in again. Automatic updates are paused. '));
                const button = document.createElement('button');
                button.textContent = 'Sign in again';
                button.addEventListener('click', () => window.location.reload());
                banner.append(button);
                document.body.prepend(banner);
            }
        }
        return response;
    };
})();
