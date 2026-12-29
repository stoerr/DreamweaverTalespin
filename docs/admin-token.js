const storyAdminToken = (() => {
    const key = origin => 'net.stoerr.aiexperiments.DreamweaverTalespin.adminToken:' + origin;
    const tokens = new Map();
    function get(origin = location.origin) {
        try {
            return localStorage.getItem(key(origin)) || tokens.get(origin) || '';
        } catch {
            return tokens.get(origin) || '';
        }
    }
    return {
        get,
        update(response, token, origin = location.origin) {
            if (response.status === 401 && get(origin) === token) {
                tokens.delete(origin);
                try { localStorage.removeItem(key(origin)); } catch {}
            } else if (response.ok || response.status === 409) {
                try {
                    localStorage.setItem(key(origin), token);
                    tokens.delete(origin);
                } catch {
                    tokens.set(origin, token);
                }
            }
        }
    };
})();
