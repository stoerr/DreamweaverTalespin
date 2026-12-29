const fs = require('fs');
const path = require('path');
const {randomBytes} = require('crypto');
const {matchesAdminToken} = require('./admin');

const LOG_HEADERS = {
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex, nofollow',
    'Referrer-Policy': 'no-referrer'
};
const MAX_LOG_BYTES = 128 * 1024;
const MAX_LOG_LINES = 250;

function hasLogAccess(authorization, token) {
    const encoded = /^Basic\s+([A-Za-z0-9+/]+={0,2})$/i.exec(authorization || '')?.[1];
    if (!encoded) return false;
    const provided = Buffer.from(encoded, 'base64').toString('utf8');
    return provided.startsWith('logs:') && matchesAdminToken(provided.slice('logs:'.length), token);
}

async function readRecentLogLines() {
    const filename = path.resolve('logs', 'dreamweaver.log');
    const file = await fs.promises.open(filename, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
    });
    if (!file) return '';
    try {
        const stats = await file.stat();
        if (!stats.isFile() || !stats.size) return '';
        const length = Math.min(stats.size, MAX_LOG_BYTES);
        const position = stats.size - length;
        const buffer = Buffer.alloc(length);
        const {bytesRead} = await file.read(buffer, {position});
        let text = buffer.toString('utf8', 0, bytesRead);
        if (position) text = text.slice(text.indexOf('\n') + 1);
        return text.trimEnd().split('\n').slice(-MAX_LOG_LINES).join('\n');
    } finally {
        await file.close();
    }
}

async function serveLogs(req, pathname, token) {
    if (!token) return {statusCode: 404, headers: LOG_HEADERS, body: 'Not found'};
    if (req.method !== 'GET' && req.method !== 'HEAD') {
        return {statusCode: 405, headers: {...LOG_HEADERS, Allow: 'GET, HEAD'}, body: 'Method not allowed'};
    }
    if (pathname === '/logs') return {statusCode: 302, headers: {...LOG_HEADERS, Location: '/logs/'}};
    if (pathname === '/logs/text') {
        const headers = {...LOG_HEADERS, 'Content-Type': 'text/plain; charset=utf-8'};
        if (!matchesAdminToken(req.headers['x-story-admin-token'], token) && !hasLogAccess(req.headers.authorization, token)) {
            return {statusCode: 401, headers, body: 'A valid admin token is required.'};
        }
        return {statusCode: 200, headers, body: req.method === 'HEAD' ? undefined : await readRecentLogLines()};
    }

    const nonce = randomBytes(18).toString('base64');
    const headers = {
        ...LOG_HEADERS,
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "default-src 'none'; script-src 'nonce-" + nonce + "'; connect-src 'self'; " +
            "style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
    };
    if (req.method === 'HEAD') return {statusCode: 200, headers};
    const body = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Server log</title><style>
body{margin:0;background:#f8f5ee;color:#28271f;font:1rem/1.5 system-ui,sans-serif}
main{max-width:90rem;margin:auto;padding:clamp(.75rem,3vw,2rem)}
header{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:.5rem 1rem}
h1{margin:0;font:500 2rem/1.2 Georgia,serif}nav{display:flex;gap:1rem}a{color:#355746}
pre{background:#fffdf8;border:1px solid #e6ded1;border-radius:.75rem;padding:1rem;white-space:pre-wrap;overflow-wrap:anywhere}
</style></head><body><main>
<header><h1>Server log</h1><nav aria-label="Log controls"><button id="log-refresh" type="button">Refresh</button><a href="#latest">Latest entry</a></nav></header>
<p>Last ${MAX_LOG_LINES} lines, up to 128 KiB.</p>
<form id="log-login" hidden>
  <label for="log-token">Admin token</label>
  <input id="log-token" type="password" required autocomplete="off">
  <button type="submit">Show logs</button>
</form>
<p id="log-status" role="status"></p>
<pre id="log-lines" hidden></pre><div id="latest"></div>
</main>
<script nonce="${nonce}" src="/weaver/admin-token.js"></script>
<script nonce="${nonce}">
const login = document.getElementById('log-login');
const input = document.getElementById('log-token');
const logStatus = document.getElementById('log-status');
const lines = document.getElementById('log-lines');

async function loadLogs(token) {
    logStatus.textContent = 'Loading logs…';
    login.hidden = true;
    try {
        const response = await fetch('/logs/text', {
            headers: {'X-Story-Admin-Token': token},
            credentials: 'omit',
            redirect: 'error',
            cache: 'no-store'
        });
        storyAdminToken.update(response, token);
        if (!response.ok) throw new Error(response.status === 401 ? 'The server rejected the admin token.' : 'Could not load the server log.');
        lines.textContent = await response.text() || 'No log entries yet.';
        lines.hidden = false;
        logStatus.textContent = '';
        if (location.hash === '#latest') document.getElementById('latest').scrollIntoView();
    } catch (error) {
        logStatus.textContent = error.message;
        login.hidden = false;
        input.focus();
    }
}

login.addEventListener('submit', event => {
    event.preventDefault();
    const token = input.value.trim();
    input.value = '';
    if (token) loadLogs(token);
});
const saved = storyAdminToken.get();
document.getElementById('log-refresh').addEventListener('click', () => location.reload());
if (saved) loadLogs(saved);
else login.hidden = false;
</script>
</body></html>`;
    return {statusCode: 200, headers, body};
}

module.exports = {serveLogs};
