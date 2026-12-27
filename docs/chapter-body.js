// Remove only matching metadata at the start. Preserve interior headings and
// trailing spaces on verse lines (Markdown hard breaks).
function normalizeChapterBody(text, title, description) {
    const key = value => (value || '').trim().replace(/\s+/g, ' ').toLowerCase();
    const lines = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
    const summary = (description || '').trim().split(/\r?\n/);
    let start = 0;
    while (start < lines.length) {
        const line = lines[start].trim();
        const heading = line.match(/^#{1,6}\s+(.+?)(?:\s+#+)?$/);
        if (!line || (heading && key(heading[1]) === key(title))) {
            start++;
        } else if (key(description) && summary.every((part, i) => key(lines[start + i]) === key(part))
            && !key(lines[start + summary.length])) {
            start += summary.length;
        } else break;
    }
    return lines.slice(start).join('\n').replace(/\n+$/, '');
}

if (typeof module !== 'undefined') module.exports = normalizeChapterBody;
