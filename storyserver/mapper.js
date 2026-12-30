const fs = require('fs');
const path = require('path');
const {matchesAdminToken} = require('./admin');
const {serveLogs} = require('./logs');
const {
    logError, serveOutline, serveChapterMarkdown, serveChapterAudio, serveFeed, serveStoryIndex, serveChapterHtml,
    serveChapterImage, serveChapterImageGeneration, serveStoryList, servePlaylist, serveZip, serveEpub, serveCoverImage,
    serveVideoGeneration, serveStoryVideo,
    serveCoverGeneration, serveCharacterSheet, serveCharacterSheetGeneration, MAX_IMAGE_CHANGES, exportStoryForSpa, importStoryFromExport
} = require('./storygen');

function sendResponse(res, result) {
    if (res.destroyed || res.writableEnded) {
        if (result && result.bodyStream) result.bodyStream.on('error', err => logError('Download failed', err)).destroy();
        return;
    }
    res.statusCode = result.statusCode;
    if (result.headers) {
        Object.keys(result.headers).forEach(function (key) {
            res.setHeader(key, result.headers[key]);
        });
    }
    if (result.bodyStream) {
        result.bodyStream.on('error', function (err) {
            logError('Download failed', err);
            if (res.headersSent) {
                res.destroy(err);
            } else {
                res.statusCode = 500;
                res.removeHeader('Content-Length');
                res.removeHeader('Content-Range');
                res.setHeader('Content-Type', 'text/plain');
                res.end('Internal server error');
            }
        });
        res.once('close', () => result.bodyStream.destroy());
        result.bodyStream.pipe(res);
        return;
    }
    if (result.body !== undefined) res.end(result.body);
    else res.end();
}

async function readRequestBody(req, limitBytes) {
    return new Promise(function (resolve, reject) {
        const chunks = [];
        let size = 0;
        req.on('data', function (chunk) {
            size += chunk.length;
            if (limitBytes && size > limitBytes) {
                reject(new Error('Payload too large'));
                req.resume();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', function () {
            if (!limitBytes || size <= limitBytes) resolve(Buffer.concat(chunks));
        });
        req.on('error', reject);
    });
}

async function respondToImageGeneration(req, res, action, generate) {
    let changes = '';
    if (req.method === 'POST') {
        // Cross-origin forms cannot send the custom header needed to start a paid image job.
        if (req.headers['x-story-action'] !== action) {
            return sendResponse(res, {statusCode: 403, body: 'Missing image generation header'});
        }
        const body = await readRequestBody(req, 16 * 1024);
        if (body.length) {
            let payload;
            try {
                payload = JSON.parse(body.toString('utf8'));
            } catch (error) {
                return sendResponse(res, {statusCode: 400, body: 'Invalid JSON'});
            }
            if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
                (payload.changes !== undefined && (typeof payload.changes !== 'string' || payload.changes.length > MAX_IMAGE_CHANGES))) {
                return sendResponse(res, {statusCode: 400, body: 'Invalid image changes'});
            }
            changes = payload.changes?.trim() || '';
        }
    }
    return sendResponse(res, await generate(changes));
}

// Serve only the public SPA assets, never files from the server's working directory.
const WEAVER_ROOT = path.join(__dirname, '..', 'docs');
const WEAVER_FILES = new Map([
    ['index.html', 'text/html; charset=utf-8'],
    ['chapter-body.js', 'application/javascript; charset=utf-8'],
    ['book-outline.js', 'application/javascript; charset=utf-8'],
    ['admin-token.js', 'application/javascript; charset=utf-8'],
    ['detail-tooltips.js', 'application/javascript; charset=utf-8'],
    ['detail-tooltips.css', 'text/css; charset=utf-8'],
    ['app.js', 'application/javascript; charset=utf-8'],
    ['createstory.js', 'application/javascript; charset=utf-8'],
    ['realtime-speech.js', 'application/javascript; charset=utf-8'],
    ['sw.js', 'application/javascript; charset=utf-8'],
    ['style.css', 'text/css; charset=utf-8'],
    ['favicon.ico', 'image/x-icon'],
    ['DALLE-DreamweaverTalespin-Profile.jpg', 'image/jpeg'],
    ['prompts/outline.md', 'text/markdown; charset=utf-8'],
    ['prompts/chapter.md', 'text/markdown; charset=utf-8'],
    ['prompts/realtime-speech.md', 'text/markdown; charset=utf-8'],
    ['prompts/storyprompt-examples.json', 'application/json; charset=utf-8'],
    ['schemas/story-outline.schema.json', 'application/json; charset=utf-8']
]);

async function serveWeaver(method, parsed, res) {
    if (method !== 'GET' && method !== 'HEAD') {
        res.setHeader('Allow', 'GET, HEAD');
        sendResponse(res, {statusCode: 405, headers: {'Content-Type': 'text/plain'}, body: 'Method not allowed'});
        return;
    }
    // A trailing slash ensures the SPA's relative asset URLs and service worker
    // resolve under /weaver/ instead of the server root.
    if (parsed.pathname === '/weaver') {
        sendResponse(res, {statusCode: 302, headers: {'Location': '/weaver/' + parsed.search}});
        return;
    }
    const asset = parsed.pathname.slice('/weaver/'.length) || 'index.html';
    const contentType = WEAVER_FILES.get(asset);
    if (!contentType) {
        sendResponse(res, {statusCode: 404, headers: {'Content-Type': 'text/plain'}, body: 'Not found'});
        return;
    }
    try {
        const data = await fs.promises.readFile(path.join(WEAVER_ROOT, asset));
        sendResponse(res, {
            statusCode: 200,
            headers: {
                'Content-Type': contentType,
                'Content-Length': data.length,
                'Cache-Control': 'no-cache',
                'X-Content-Type-Options': 'nosniff'
            },
            body: method === 'HEAD' ? undefined : data
        });
    } catch (error) {
        const missing = error.code === 'ENOENT' || error.code === 'ENOTDIR';
        sendResponse(res, {
            statusCode: missing ? 404 : 500,
            headers: {'Content-Type': 'text/plain'},
            body: missing ? 'Not found' : 'Unable to read SPA asset'
        });
    }
}

async function handleRequest(req, res, serverConfig) {
    const method = req.method || 'GET';

    const parsed = new URL(req.url, 'http://localhost');
    const pathname = parsed.pathname || '/';
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (pathname === '/logs' || pathname === '/logs/' || pathname === '/logs/text') {
        try {
            sendResponse(res, await serveLogs(req, pathname, serverConfig.adminToken));
        } catch (error) {
            logError('Could not read the server log', error);
            sendResponse(res, {statusCode: 500, headers: {'Cache-Control': 'no-store'}, body: 'Could not read the server log.'});
        }
        return;
    }
    if (pathname === '/weaver' || pathname.startsWith('/weaver/')) {
        await serveWeaver(method, parsed, res);
        return;
    }
    if (pathname === '/') {
        res.statusCode = 302;
        res.setHeader('Location', '/storyindex.html');
        res.end();
        return;
    }
    if (pathname === '/storyindex.html' || pathname === '/storyindex') {
        if (method !== 'GET') {
            res.statusCode = 405;
            res.setHeader('Content-Type', 'text/plain');
            res.end('Method not allowed');
            return;
        }
        const result = await serveStoryList(serverConfig).catch(function (e) {
            logError('Failed listing stories', e);
            return {statusCode: 500, headers: {'Content-Type': 'text/plain'}, body: 'Internal server error. See server logs for details.'};
        });
        sendResponse(res, result);
        return;
    }
    if (pathname === '/robots.txt') {
        if (method !== 'GET') {
            res.statusCode = 405;
            res.setHeader('Content-Type', 'text/plain');
            res.end('Method not allowed');
            return;
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/plain');
        res.end('User-agent: *\nAllow: /\nNoindex: /\n');
        return;
    }

    const parts = (pathname).split('/').filter(function (p) { return p; });

    if (parts.length < 2 || parts[0] !== 'stories') {
        res.statusCode = 404;
        res.setHeader('Content-Type', 'text/plain');
        res.end('Not found');
        return;
    }

    const slug = parts[1];
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(slug)) {
        sendResponse(res, {statusCode: 400, body: 'Invalid story ID'});
        return;
    }
    // A disconnected or slow client must not hold up shared generation or streaming.
    const deadline = setTimeout(() => {
        if (!res.headersSent && !res.destroyed) sendResponse(res, {statusCode: 504, body: 'Generation still pending. Retry later.'});
    }, 15 * 60 * 1000);
    res.once('close', () => clearTimeout(deadline));
    res.once('finish', () => clearTimeout(deadline));

    const isStoryExport = parts.length === 3 && parts[2] === 'export.json';
    const transferMethod = isStoryExport ? 'GET' : parts.length === 2 ? 'POST' : null;
    const transferToken = isStoryExport ? serverConfig.importToken : serverConfig.adminToken;
    // The browser SPA uses an explicit token for cross-origin transfers.
    if (transferMethod && transferToken && (method === transferMethod || method === 'OPTIONS')) {
        res.setHeader('Access-Control-Allow-Origin', '*');
        if (method === 'OPTIONS') {
            res.setHeader('Access-Control-Allow-Methods', transferMethod);
            res.setHeader('Access-Control-Allow-Headers', isStoryExport ? 'X-Story-Import-Token' : 'Content-Type, X-Story-Admin-Token');
            res.statusCode = 204;
            res.end();
            return;
        }
    }

    // Explicit story writes use a header rather than browser-managed log viewer credentials.
    // Lazy generation and status polling use GET and HEAD and remain public.
    if (method === 'POST') {
        const headers = {'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8'};
        if (!serverConfig.adminToken) {
            return sendResponse(res, {statusCode: 403, headers, body: 'Admin actions are disabled on this server.'});
        }
        if (!matchesAdminToken(req.headers['x-story-admin-token'], serverConfig.adminToken)) {
            return sendResponse(res, {statusCode: 401, headers, body: 'A valid admin token is required.'});
        }
    }

    try {
        if (isStoryExport && method === 'GET') {
            const adminAuthorized = matchesAdminToken(req.headers['x-story-admin-token'], serverConfig.adminToken);
            if (serverConfig.importToken && req.headers['x-story-import-token'] !== serverConfig.importToken && !adminAuthorized) {
                return sendResponse(res, {statusCode: 401, headers: {'Cache-Control': 'no-store'}, body: 'Unauthorized'});
            }
            const result = await exportStoryForSpa(slug, serverConfig);
            if (adminAuthorized) result.headers['X-Story-Admin-Authorized'] = 'true';
            return sendResponse(res, result);
        }
        if (method === 'POST' && parts.length === 2) {
            const bodyBuf = await readRequestBody(req, 10 * 1024 * 1024);
            let payload = null;
            try {
                payload = JSON.parse(bodyBuf.toString('utf8'));
            } catch (e) {
                res.statusCode = 400;
                res.setHeader('Content-Type', 'text/plain');
                res.end('Invalid JSON');
                return;
            }
            const result = await importStoryFromExport(slug, payload, serverConfig);
            sendResponse(res, result);
            return;
        }

        if ((method === 'GET' || method === 'POST') && parts.length === 3 && parts[2] === 'video-generation') {
            if (method === 'POST' && req.headers['x-story-action'] !== 'generate-video') {
                return sendResponse(res, {statusCode: 403, body: 'Missing video generation header'});
            }
            return sendResponse(res, await serveVideoGeneration(slug, serverConfig, method));
        }
        if ((method === 'GET' || method === 'HEAD') && parts.length === 3 && parts[2] === slug + '.mp4') {
            return sendResponse(res, await serveStoryVideo(slug, serverConfig, method, req.headers.range));
        }
        if ((method === 'GET' || method === 'HEAD') && parts.length === 4 && parts[2] === 'audio') {
            const match = /^(\d+)\.mp3$/.exec(parts[3]);
            if (match) {
                const index = Number(match[1]);
                if (!Number.isSafeInteger(index) || index < 1) return sendResponse(res, {statusCode: 404});
                const result = await serveChapterAudio(slug, index, serverConfig, method, req.headers.range, res);
                return sendResponse(res, result);
            }
        }
        if ((method === 'GET' || method === 'HEAD') && parts.length === 3 && parts[2] === 'cover.jpg') {
            const result = await serveCoverImage(slug, serverConfig, method);
            return sendResponse(res, result);
        }
        if ((method === 'GET' || method === 'POST') && parts.length === 3 && parts[2] === 'cover-generation') {
            return await respondToImageGeneration(req, res, 'regenerate-cover',
                changes => serveCoverGeneration(slug, serverConfig, method, changes));
        }
        if ((method === 'GET' || method === 'POST') && parts.length === 3 && parts[2] === 'chapter-image-generation') {
            if (method === 'POST' && req.headers['x-story-action'] !== 'generate-chapter-images') {
                return sendResponse(res, {statusCode: 403, body: 'Missing chapter image generation header'});
            }
            return sendResponse(res, await serveChapterImageGeneration(slug, serverConfig, method));
        }
        if (method === 'POST' && parts.length === 4 && parts[2] === 'chapter-image-generation' && /^\d+$/.test(parts[3])) {
            const index = Number(parts[3]);
            if (!Number.isSafeInteger(index) || index < 1) return sendResponse(res, {statusCode: 404});
            return await respondToImageGeneration(req, res, 'regenerate-chapter-image',
                changes => serveChapterImageGeneration(slug, serverConfig, method, index, changes));
        }
        if ((method === 'GET' || method === 'HEAD') && parts.length === 4 && parts[2] === 'characters') {
            const result = await serveCharacterSheet(slug, parts[3], serverConfig, method);
            return sendResponse(res, result);
        }
        if ((method === 'GET' || method === 'POST') && parts.length === 5 && parts[2] === 'characters' && parts[4] === 'generation') {
            return await respondToImageGeneration(req, res, 'regenerate-character-sheet',
                changes => serveCharacterSheetGeneration(slug, parts[3], serverConfig, method, changes));
        }
        if ((method === 'GET' || method === 'HEAD') && parts.length === 4 && parts[2] === 'chapters') {
            const image = /^([0-9]+)\.jpg$/.exec(parts[3]);
            if (image) {
                const index = Number(image[1]);
                if (!Number.isSafeInteger(index) || index < 1) return sendResponse(res, {statusCode: 404});
                const result = await serveChapterImage(slug, index, serverConfig, method);
                return sendResponse(res, result);
            }
        }
        if (method !== 'GET') return sendResponse(res, {statusCode: 405, body: 'Method not allowed'});

        if (parts.length === 2) {
            const result = await serveStoryIndex(slug, serverConfig);
            sendResponse(res, result);
            return;
        }

        if (parts[2] === 'index.html' && parts.length === 3) {
            const result = await serveStoryIndex(slug, serverConfig);
            sendResponse(res, result);
            return;
        }

        if (parts[2] === 'outline.json' && parts.length === 3) {
            const result = await serveOutline(slug, serverConfig);
            sendResponse(res, result);
            return;
        }

        if (parts[2] === 'feed.rss' && parts.length === 3) {
            const result = await serveFeed(slug, serverConfig);
            sendResponse(res, result);
            return;
        }

        if (parts[2] === 'audio' && parts.length === 4 && parts[3] === slug + '.m3u') {
            const result = await servePlaylist(slug, serverConfig);
            sendResponse(res, result);
            return;
        }
        if (parts[2] === 'audio' && parts.length === 4 && parts[3] === slug + '.zip') {
            const result = await serveZip(slug, serverConfig);
            sendResponse(res, result);
            return;
        }
        if (parts[2] === slug + '.epub' && parts.length === 3) {
            const result = await serveEpub(slug, serverConfig);
            sendResponse(res, result);
            return;
        }
        if (parts[2] === 'chapters' && parts.length === 4) {
            const chapterMatch = parts[3].match(/^0*([0-9]+)\.(md|html)$/);
            if (!chapterMatch) {
                res.statusCode = 404;
                res.setHeader('Content-Type', 'text/plain');
                res.end('Not found');
                return;
            }
            const index = Number(chapterMatch[1]);
            if (!Number.isSafeInteger(index) || index < 1) return sendResponse(res, {statusCode: 404});
            if (chapterMatch[2] === 'md') {
                const result = await serveChapterMarkdown(slug, index, serverConfig);
                sendResponse(res, result);
                return;
            }
            if (chapterMatch[2] === 'html') {
                const result = await serveChapterHtml(slug, index, serverConfig);
                sendResponse(res, result);
                return;
            }
        }

        res.statusCode = 404;
        res.setHeader('Content-Type', 'text/plain');
        res.end('Not found');
    } catch (e) {
        if (e.message === 'Payload too large') return sendResponse(res, {statusCode: 413, body: e.message});
        logError(method + ' ' + pathname + ' failed', e);
        if (res.destroyed || res.writableEnded) return;
        res.statusCode = 500;
        res.setHeader('Content-Type', 'text/plain');
        res.end('Internal server error. See server logs for details.');
    }
}

module.exports = {
    handleRequest
};
