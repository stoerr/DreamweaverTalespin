const fs = require('fs');
const path = require('path');
const {promisify} = require('util');
const execFile = promisify(require('child_process').execFile);
const filename = index => String(index).padStart(3, '0') + '.mp3';

function playlist(outline, prefix = '') {
    const lines = ['#EXTM3U'];
    outline.chapters.forEach((ch, i) => {
        const title = ch.chaptertitle || ch.title || ('Chapter ' + (i + 1));
        lines.push('#EXTINF:-1,' + title.replace(/[\r\n]+/g, ' '), prefix + filename(i + 1));
    });
    return lines.join('\n') + '\n';
}

async function audioResponse(file, method, range) {
    const {size} = await fs.promises.stat(file);
    const headers = {'Content-Type': 'audio/mpeg', 'Accept-Ranges': 'bytes', 'Content-Length': size};
    if (method === 'HEAD') return {statusCode: 200, headers};
    // Ignore unsupported units and multipart requests, returning the full file.
    const match = range && /^bytes=(\d*)-(\d*)$/i.exec(range);
    if (!match) return {statusCode: 200, headers, bodyStream: fs.createReadStream(file)};
    const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
    const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
    if (start > end || start >= size) {
        return {statusCode: 416, headers: {'Content-Range': 'bytes */' + size, 'Accept-Ranges': 'bytes'}};
    }
    headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
    headers['Content-Length'] = end - start + 1;
    return {statusCode: 206, headers, bodyStream: fs.createReadStream(file, {start, end})};
}

async function runTool(command, args, cwd) {
    await execFile(command, args, {cwd, timeout: 300000, killSignal: 'SIGKILL'});
}

async function publishCharacterSheet(file, image, name) {
    const dir = await fs.promises.mkdtemp(path.join(path.dirname(file), '.character-'));
    try {
        const caption = name.replace(/[\u0000\r\n\t]+/g, ' ');
        const fontSize = Math.max(1, Math.min(28, Math.floor(704 / [...caption].length)));
        await fs.promises.writeFile(path.join(dir, 'source.jpg'), image);
        await fs.promises.writeFile(path.join(dir, 'caption.txt'), caption, 'utf8');
        const filters = [
            'scale=768:512:flags=lanczos',
            'drawbox=x=0:y=454:w=768:h=58:color=0xf8f2e8:t=fill',
            'drawtext=textfile=caption.txt:expansion=none:fontcolor=0x242630:fontsize=' + fontSize +
                ':x=(w-tw)/2:y=454+(58-th)/2'
        ];
        await runTool('ffmpeg', [
            '-nostdin', '-loglevel', 'error', '-i', 'source.jpg', '-vf', filters.join(','),
            '-frames:v', '1', '-q:v', '2', '-update', '1', 'sheet.jpg'
        ], dir);
        await fs.promises.rename(path.join(dir, 'sheet.jpg'), file);
    } finally {
        await fs.promises.rm(dir, {recursive: true, force: true});
    }
}

async function publishMp3(file, parts, index, config, cover) {
    const dir = await fs.promises.mkdtemp(path.join(path.dirname(file), '.audio-'));
    try {
        const tagged = path.join(dir, 'tagged.mp3');
        const inputs = [];
        for (const [i, data] of parts.entries()) {
            const name = filename(i + 1);
            await fs.promises.writeFile(path.join(dir, name), data);
            inputs.push('file ' + name);
        }
        await fs.promises.writeFile(path.join(dir, 'inputs.txt'), inputs.join('\n') + '\n');
        const args = ['-nostdin', '-loglevel', 'error', '-f', 'concat', '-i', 'inputs.txt'];
        if (cover) args.push('-i', cover);
        args.push('-map', '0:a:0', '-c:a', 'copy', '-id3v2_version', '3');
        if (cover) args.push('-map', '1:v:0', '-c:v', 'copy', '-disposition:v:0', 'attached_pic',
            '-metadata:s:v:0', 'comment=Cover (front)');
        args.push('-metadata', 'track=' + index, '-metadata',
            'title=' + (config.title ? config.title + ' - ' : '') + 'Chapter ' + index);
        if (config.title) args.push('-metadata', 'album=' + config.title);
        if (config.author) args.push('-metadata', 'artist=' + config.author);
        await runTool('ffmpeg', [...args, tagged], dir);
        await fs.promises.rename(tagged, file);
    } finally {
        await fs.promises.rm(dir, {recursive: true, force: true});
    }
}

module.exports = {playlist, audioResponse, runTool, publishCharacterSheet, publishMp3};
