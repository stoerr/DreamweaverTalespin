const http = require('http');
const fs = require('fs');
const path = require('path');
const {handleRequest} = require('./mapper');
const {DEFAULT_TTS_MODEL, DEFAULT_VOICE} = require('./openai');
const {STORIES_DIR, DEFAULT_IMAGE_QUALITY, DEFAULT_IMAGE_SIZE} = require('./storygen');
const {assertSupportedRuntime} = require('./runtime');

function parseConfigLine(line) {
    const idx = line.indexOf('=');
    if (idx === -1) return null;
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    if (!key) return null;
    return {key: key, value: value};
}

function loadServerConfig() {
    const defaults = {
        port: 3001,
        storiesDir: STORIES_DIR,
        chatModel: 'gpt-5.1',
        temperature: 1,
        ttsModel: DEFAULT_TTS_MODEL,
        imageModel: 'gpt-image-2.5-flare',
        imageQuality: DEFAULT_IMAGE_QUALITY,
        imageSize: DEFAULT_IMAGE_SIZE,
        voice: DEFAULT_VOICE,
        serviceTier: null,
        importToken: null,
        adminToken: null,
        baseUrl: null,
        faviconPath: null
    };

    const confFile = path.resolve(process.cwd(), 'server.conf');
    const confDir = path.dirname(confFile);
    const faviconPath = path.join(confDir, 'favicon.ico');
    let parsed = {};
    try {
        const text = fs.readFileSync(confFile, 'utf8');
        const lines = text.split(/\r?\n/);
        lines.forEach(function (line) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('#')) return;
            const parsedLine = parseConfigLine(trimmed);
            if (!parsedLine) return;
            parsed[parsedLine.key] = parsedLine.value;
        });
    } catch (e) {
        // no server.conf present – keep defaults
    }

    const cfg = Object.assign({}, defaults, parsed);
    if (cfg.port) cfg.port = parseInt(cfg.port, 10);
    if (cfg.temperature !== undefined) cfg.temperature = parseFloat(cfg.temperature);
    cfg.baseUrl = cfg.baseUrl || cfg.url || 'http://localhost:' + cfg.port;
    if (cfg.storiesDir) cfg.storiesDir = path.resolve(cfg.storiesDir);
    if (fs.existsSync(faviconPath)) cfg.faviconPath = faviconPath;

    return cfg;
}

function start() {
    assertSupportedRuntime();
    const serverConfig = loadServerConfig();

    const server = http.createServer(function (req, res) {
        if (req.url === '/favicon.ico' && serverConfig.faviconPath) {
            fs.createReadStream(serverConfig.faviconPath)
                .on('error', function () {
                    res.statusCode = 500;
                    res.setHeader('Content-Type', 'text/plain');
                    res.end('Failed to load favicon');
                })
                .pipe(res);
            res.statusCode = 200;
            res.setHeader('Content-Type', 'image/x-icon');
            return;
        }
        handleRequest(req, res, serverConfig);
    });

    server.listen(serverConfig.port, function () {
        console.error(new Date().toISOString().split('.')[0] + ' INFO ' + 'Node.js ' + process.version + ' at ' + process.execPath);
        console.error(new Date().toISOString().split('.')[0] + ' INFO ' + 'Story server listening on port ' + serverConfig.port + ' using stories dir ' + serverConfig.storiesDir);
    });
}

if (require.main === module) {
    start();
}

module.exports = {start};
