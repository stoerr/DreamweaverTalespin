// Realtime narration uses Node's built-in browser-compatible WebSocket.
function assertSupportedRuntime() {
    const major = Number(process.versions.node.split('.')[0]);
    if (major >= 22 && typeof globalThis.WebSocket === 'function') return;
    throw new Error('Story server requires Node.js 22 or newer with the built-in WebSocket enabled. ' +
        'Running ' + process.version + ' at ' + process.execPath +
        '; WebSocket is ' + typeof globalThis.WebSocket + '. ' +
        'Upgrade Node.js and ensure the service/cron PATH selects that installation, then restart the server. ' +
        'Remove --no-experimental-websocket from Node arguments or NODE_OPTIONS if set.');
}

if (require.main === module) {
    try {
        assertSupportedRuntime();
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}

module.exports = {assertSupportedRuntime};
