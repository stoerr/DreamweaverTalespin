// Store API key in localStorage for convenience
// Note: localStorage is appropriate for this client-side-only app where the API key
// is used directly from the browser to call OpenAI's API. The key never goes to our servers.
// Users should be aware that localStorage is accessible to any script on the same origin.
const API_KEY_STORAGE = 'chatgpt_api_key';
// Key from Requirements.md to store/restore the last story prompt
const STORY_PROMPT_STORAGE = 'net.stoerr.aiexperiments.DreamweaverTalespin.storyprompt';
const EMPTY_STORY_PROMPT_OPTION = '__empty_story_prompt__';
// Store last selected voice
// Store OpenAI TTS preferences
const OPENAI_VOICE_STORAGE = 'net.stoerr.aiexperiments.DreamweaverTalespin.openaivoice';
const BROWSER_VOICE_STORAGE = 'net.stoerr.aiexperiments.DreamweaverTalespin.browservoice';
const BROWSER_TTS_MODEL = 'browser-voice';
const REALTIME_MODELS = ['gpt-realtime-2.1-mini', 'gpt-realtime-2.1'];
const DEFAULT_REALTIME_VOICE = 'marin';
const OPENAI_INSTRUCTIONS_STORAGE = 'net.stoerr.aiexperiments.DreamweaverTalespin.openaiinstructions';
const OPENAI_TTS_MODEL_STORAGE = 'net.stoerr.aiexperiments.DreamweaverTalespin.openaimodel';
const MODEL_STORAGE = 'net.stoerr.aiexperiments.DreamweaverTalespin.model'; // chapter model (legacy key kept)
const OUTLINE_MODEL_STORAGE = 'net.stoerr.aiexperiments.DreamweaverTalespin.outlinemodel';
// Store the complete story state (outline, chapters, metadata)
const STORY_STATE_STORAGE = 'net.stoerr.aiexperiments.DreamweaverTalespin.storystate';
const SAVED_STORIES_STORAGE = 'net.stoerr.aiexperiments.DreamweaverTalespin.savedstories';
const STORY_SERVER_STORAGE = 'net.stoerr.aiexperiments.DreamweaverTalespin.storyserver';
const SAVED_STORY_SELECTION_STORAGE = 'net.stoerr.aiexperiments.DreamweaverTalespin.savedstoryselection';
// Store settings (autoplay, language, system prompts)
const SETTINGS_STORAGE = 'net.stoerr.aiexperiments.DreamweaverTalespin.settings';
// Store the current reading position (chapter index)
const READING_POSITION_STORAGE = 'net.stoerr.aiexperiments.DreamweaverTalespin.readingposition';

// DOM elements
const outlineModelSelect = document.getElementById('outline-model-select');
const chapterModelSelect = document.getElementById('chapter-model-select');
const outlineSystemPromptInput = document.getElementById('outline-system-prompt');
const chapterSystemPromptInput = document.getElementById('chapter-system-prompt');
const storyPromptInput = document.getElementById('story-prompt');
const generateOutlineBtn = document.getElementById('generate-outline');
const resetPromptsBtn = document.getElementById('reset-prompts');
const newStoryBtn = document.getElementById('new-story');
const outlineList = document.getElementById('outline-list');
const storySchemeContainer = document.getElementById('story-scheme-container');
const generateChapterBtn = document.getElementById('generate-chapter');
const generateNextBgBtn = document.getElementById('generate-next-bg');
const generateWholeStoryBtn = document.getElementById('generate-whole-story');
const chapterContainer = document.getElementById('chapter-container');
const playBtn = document.getElementById('play-btn');
const continueBtn = document.getElementById('continue-btn');
const pauseBtn = document.getElementById('pause-btn');
const previousParagraphBtn = document.getElementById('previous-paragraph-btn');
const nextParagraphBtn = document.getElementById('next-paragraph-btn');
const stopBtn = document.getElementById('stop-btn');
const trackBtn = document.getElementById('track-btn');
const copyStoryBtn = document.getElementById('copy-story-btn');
const exportStoryBtn = document.getElementById('export-story-btn');
const importStoryBtn = document.getElementById('import-story-btn');
const downloadChapterBtn = document.getElementById('download-chapter-audio');
const languageSelect = document.getElementById('language-select');
const autoplayCheckbox = document.getElementById('autoplay');
const storyExamplesSelect = document.getElementById('story-examples');
const openaiVoiceSelect = document.getElementById('openai-voice-select');
const voiceLabel = document.getElementById('tts-voice-label');
const ttsHelp = document.getElementById('tts-help');
const openAIVoiceOptions = Array.from(openaiVoiceSelect.options, opt => ({value: opt.value, label: opt.textContent}));
let openAIVoicePreference = DEFAULT_REALTIME_VOICE;
let browserVoicePreference = '';
const openaiInstructionsSelect = document.getElementById('openai-instructions-select');
const openaiInstructionsTextarea = document.getElementById('openai-instructions-textarea');
const openaiInstructionsGroup = document.getElementById('openai-instructions-group');
const openaiTTSModelSelect = document.getElementById('openai-tts-model-select');
const activityLog = document.getElementById('activity-log');
const storyStorageDialog = document.getElementById('story-storage-dialog');
const storyStorageNameInput = document.getElementById('story-storage-name');
const storyStorageList = document.getElementById('story-storage-list');
const storyStorageSaveBtn = document.getElementById('story-storage-save');
const storyStorageLoadBtn = document.getElementById('story-storage-load');
const storyStorageDeleteBtn = document.getElementById('story-storage-delete');

// Activity logging helpers
function logActivity(message) {
    const timestamp = new Date().toLocaleTimeString();
    const logMessage = `[${timestamp}] ${message}\n`;
    if (activityLog) {
        activityLog.value += logMessage;
        // Auto-scroll to bottom
        activityLog.scrollTop = activityLog.scrollHeight;
    }
    console.log(message);
}

// Log the payload only, never HTTP headers or WebSocket authentication protocols.
// Keep the original request unchanged and preserve nested objects/arrays in the log.
function logOpenAIRequest(method, endpoint, body) {
    const summary = body === undefined ? '' : ' ' + JSON.stringify(body, (key, value) => {
        if (/^(authorization|api[_-]?key|client[_-]?secret|access[_-]?token|secret|password)$/i.test(key)) {
            return '[redacted]';
        }
        if (typeof value !== 'string' || value.length <= 80) return value;
        // Count Unicode code points so truncation does not split surrogate pairs.
        const chars = Array.from(value);
        return chars.length <= 80 ? value : chars.slice(0, 38).join('') + '...' + chars.slice(-39).join('');
    });
    logActivity('OpenAI ' + method + ' ' + endpoint + summary);
}

function logError(message, error) {
    let errorMsg = message;
    if (error) {
        // Include detailed error information for debugging on mobile
        errorMsg += `: ${error.message || String(error)}`;
        if (error.stack) {
            errorMsg += `\nStack: ${error.stack}`;
        }
        // Include any additional error properties
        if (error.error) {
            errorMsg += `\nDetails: ${JSON.stringify(error.error)}`;
        }
        if (error.type) {
            errorMsg += `\nType: ${error.type}`;
        }
    }
    logActivity(`❌ ERROR: ${errorMsg}`);
    console.error(message, error);
}

// This array will be replaced with contents of ./prompts/storyprompt-examples.json if available
let loadedExamples = [];

// Store the default prompts loaded from files so we can reset them later
let defaultOutlinePrompt = '';
let defaultChapterPrompt = '';

let outline = []; // {title, description, details, chapterText (optional)}
let storyTitle = null; // Book title from outline generation
let storySubtitle = null; // Book subtitle from outline generation
let storyDescription = null; // Book description from outline generation
let storyDetails = null;
let bookConcept = {};
let storyCharacters = null; // Main characters with names, descriptions, and optional characterDetails
let selectedIndex = null;
let isGenerating = false;
let generatingChapterIndex = null; // Track which chapter is being generated
let chapterGenerationPromise = null; // Promise for the current chapter generation
let outlineGenerationPromise = null;
let generationRevision = null;
let generationController = null;
let storyRevision = 0;
let activePlayback = null;
let queuedPrefetch = null;
let currentParagraphs = [];
let currentParagraphChapterIdx = null;
let currentHighlightedParagraphIndex = null;
let isGeneratingWholeStory = false;
let downloadableChapterUrl = null;
let downloadableChapterFilename = null;

const PLAYBACK_RETRY_DELAYS_MS = [1000, 4000, 16000];

// Missing offline content cannot be generated by retrying a speech operation.
class PlaybackUnavailableError extends Error {}

// Only the active session may render, play audio or update reading progress.
class PlaybackSession {
    constructor(chapterIdx) {
        this.chapterIdx = chapterIdx;
        this.controller = new AbortController();
        this.signal = this.controller.signal;
        this.paused = false;
        this.phase = 'buffering';
        this.realtimeAudio = null;
        this.browserMediaAudio = null;
        this.browserMediaURL = null;
        this.browserMediaCommand = 0;
        this.browserMediaPriming = false;
        this.audioUnlockURL = null;
        this.lastAudioURL = null;
        this.realtimePlayer = null;
        this.realtimeChunk = null;
        this.utterance = null;
        this.speechPosition = null;
        this.positionChar = 0; // Last displayed/selected playback position, including buffering.
        this.browserVoiceMode = isBrowserVoiceMode();
        this.ttsModel = openaiTTSModelSelect.value;
        this.resume = null;
        this.resumePromise = null;
    }

    isCurrent() {
        return activePlayback === this && !this.signal.aborted;
    }

    check() {
        if (!this.isCurrent()) throw new DOMException('Playback cancelled', 'AbortError');
    }

    // Stop waiting immediately on cancellation, even for shared chapter generation
    // or a network operation that does not honor AbortSignal.
    wait(promise) {
        return new Promise((resolve, reject) => {
            const abort = () => {
                this.signal.removeEventListener('abort', abort);
                reject(new DOMException('Playback cancelled', 'AbortError'));
            };
            this.signal.addEventListener('abort', abort, {once: true});
            Promise.resolve(promise).then(
                value => {
                    this.signal.removeEventListener('abort', abort);
                    if (this.isCurrent()) resolve(value);
                    else abort();
                },
                error => {
                    this.signal.removeEventListener('abort', abort);
                    reject(error);
                }
            );
            if (!this.isCurrent()) abort();
        });
    }

    async waitUntilResumed() {
        while (this.paused) await this.wait(this.resumePromise);
        this.check();
    }

    async delay(ms) {
        let timer;
        try {
            await this.wait(new Promise(resolve => {
                timer = setTimeout(resolve, ms);
            }));
        } finally {
            clearTimeout(timer);
        }
    }
}

// Screen wake lock is shared across consecutive playback sessions.
let wakeLock = null;
let wakeLockRequest = null;

// Helpers: API key stored only in localStorage; UI input removed per request
function setApiKey(key) {
    if (key) localStorage.setItem(API_KEY_STORAGE, key);
}

function getApiKey() {
    return localStorage.getItem(API_KEY_STORAGE) || null;
}

// Save complete story state to localStorage
function saveStoryState() {
    try {
        const state = {
            outline: outline,
            storyTitle: storyTitle,
            storySubtitle: storySubtitle,
            storyDescription: storyDescription,
            storyDetails: storyDetails,
            ...bookConcept,
            storyCharacters: storyCharacters,
            selectedIndex: selectedIndex,
            timestamp: Date.now()
        };
        localStorage.setItem(STORY_STATE_STORAGE, JSON.stringify(state));
        logActivity('💾 Story state saved to local storage');
    } catch (e) {
        console.warn('Could not save story state:', e);
        logError('Failed to save story state', e);
    }
}

function isStoryState(value) {
    return value && typeof value === 'object' && !Array.isArray(value) &&
        (Array.isArray(value.outline) || Array.isArray(value.storyCharacters) ||
            Object.keys(window.BookOutline?.readConcept(value) || {}).length > 0 ||
            [value.storyTitle, value.storySubtitle, value.storyDescription, value.storyDetails]
                .some(field => typeof field === 'string'));
}

function restoreStoryFields(state, {normalizeText = false} = {}) {
    const text = value => typeof value === 'string' ? value : '';
    outline = Array.isArray(state.outline) ? state.outline.map((chapter, index) => {
        const savedTitle = text(chapter?.title);
        const title = savedTitle.trim() ? savedTitle : `Chapter ${index + 1}`;
        const description = text(chapter?.description);
        const chapterText = text(chapter?.chapterText);
        return {
            ...(chapter && typeof chapter === 'object' && !Array.isArray(chapter) ? chapter : {}),
            title,
            description,
            details: text(chapter?.details),
            chapterText: (chapterText && normalizeText && typeof normalizeChapterBody === 'function'
                ? normalizeChapterBody(chapterText, title, description) : chapterText) || null
        };
    }) : [];
    storyTitle = text(state.storyTitle) || null;
    storySubtitle = text(state.storySubtitle) || null;
    storyDescription = text(state.storyDescription) || null;
    storyDetails = text(state.storyDetails) || null;
    bookConcept = window.BookOutline?.readConcept(state) || {};
    storyCharacters = Array.isArray(state.storyCharacters) ? state.storyCharacters.map(character => ({
        ...(character && typeof character === 'object' && !Array.isArray(character) ? character : {}),
        name: text(character?.name),
        description: text(character?.description),
        characterDetails: text(character?.characterDetails)
    })).filter(character => character.name || character.description || character.characterDetails) : null;
    selectedIndex = Number.isInteger(state.selectedIndex) && outline[state.selectedIndex] ? state.selectedIndex : null;
}

// Load story state from localStorage
function loadStoryState() {
    try {
        const stored = localStorage.getItem(STORY_STATE_STORAGE);
        if (!stored) return false;

        const state = JSON.parse(stored);
        if (!isStoryState(state)) return false;
        restoreStoryFields(state);

        renderOutline();
        // An explicit URL chapter takes precedence over the stored selection.
        const linkedIndex = chapterIndexFromAnchor();
        const initialIndex = outline[linkedIndex] ? linkedIndex : selectedIndex;
        if (initialIndex !== null) {
            selectOutlineIndex(initialIndex, false, 'replace');
        } else if (outline.length > 0) {
            updateChapterAnchor(null, 'replace');
            showMessageInChapterContainer('<div class="placeholder">Story loaded. Select a chapter to view or generate.</div>');
        }
        // With no outline yet, leave a chapter anchor intact until a story is available.

        const date = state.timestamp ? new Date(state.timestamp).toLocaleString() : 'unknown';
        logActivity(`📂 Story state loaded from local storage (saved: ${date})`);
        return true;
    } catch (e) {
        console.warn('Could not load story state:', e);
        logError('Failed to load story state', e);
        return false;
    }
}

// Save settings to localStorage
function saveSettings() {
    try {
        const settings = {
            autoplay: autoplayCheckbox ? autoplayCheckbox.checked : true,
            language: languageSelect ? languageSelect.value : '',
            outlineSystemPrompt: outlineSystemPromptInput ? outlineSystemPromptInput.value : '',
            chapterSystemPrompt: chapterSystemPromptInput ? chapterSystemPromptInput.value : ''
        };
        localStorage.setItem(SETTINGS_STORAGE, JSON.stringify(settings));
    } catch (e) {
        console.warn('Could not save settings:', e);
    }
}

// Load settings from localStorage
function loadSettings() {
    try {
        const stored = localStorage.getItem(SETTINGS_STORAGE);
        if (!stored) return false;

        const settings = JSON.parse(stored);
        if (autoplayCheckbox && typeof settings.autoplay === 'boolean') {
            autoplayCheckbox.checked = settings.autoplay;
        }
        if (languageSelect && typeof settings.language === 'string') {
            languageSelect.value = settings.language;
        }
        // System prompts will be loaded later from files, don't restore them
        return true;
    } catch (e) {
        console.warn('Could not load settings:', e);
        return false;
    }
}

// Save reading position to localStorage
function saveReadingPosition(chapterIndex, charIndex = 0) {
    try {
        const position = { chapter: chapterIndex, char: charIndex };
        localStorage.setItem(READING_POSITION_STORAGE, JSON.stringify(position));
        if (charIndex > 0) {
            logActivity(`💾 Reading position saved: chapter ${chapterIndex + 1}, character ${charIndex}`);
        } else {
            logActivity(`💾 Reading position saved: chapter ${chapterIndex + 1}`);
        }
    } catch (e) {
        console.warn('Could not save reading position:', e);
    }
}

// Load reading position from localStorage
function loadReadingPosition() {
    try {
        const stored = localStorage.getItem(READING_POSITION_STORAGE);
        if (stored) {
            // Try to parse as new format (object with chapter and char)
            try {
                const position = JSON.parse(stored);
                if (Number.isInteger(position?.chapter) && position.chapter >= 0) {
                    return {
                        chapter: position.chapter,
                        char: Number.isInteger(position.char) && position.char >= 0 ? position.char : 0
                    };
                }
            } catch (e) {
                // Fall back to old format (just a number)
            }

            // Old format: just a chapter number
            const pos = parseInt(stored, 10);
            if (!isNaN(pos) && pos >= 0) {
                return { chapter: pos, char: 0 };
            }
        }
    } catch (e) {
        console.warn('Could not load reading position:', e);
    }
    return null;
}

// Clear reading position from localStorage
function clearReadingPosition() {
    try {
        localStorage.removeItem(READING_POSITION_STORAGE);
        logActivity('🗑️ Reading position cleared');
    } catch (e) {
        console.warn('Could not clear reading position:', e);
    }
}

function shouldUseCustomInstructionsTextarea() {
    return !isBrowserVoiceMode();
}

function getCurrentVoiceInstructions() {
    return openaiInstructionsTextarea?.value || '';
}

function persistVoiceInstructions() {
    try {
        localStorage.setItem(OPENAI_INSTRUCTIONS_STORAGE, getCurrentVoiceInstructions());
    } catch (e) {
    }
}

function updateVoiceInstructionsUI() {
    const browserMode = isBrowserVoiceMode();
    openaiInstructionsGroup?.classList.toggle('d-none', browserMode);
    openaiInstructionsTextarea?.classList.toggle('d-none', browserMode);
}

function setWholeStoryGenerationState(running) {
    isGeneratingWholeStory = running;
    if (generateChapterBtn) generateChapterBtn.disabled = running;
    if (generateNextBgBtn) generateNextBgBtn.disabled = running;
    if (generateWholeStoryBtn) generateWholeStoryBtn.disabled = running;
}

function slugifyForFilename(text, fallback = 'item', maxLength = 28) {
    const base = (text || fallback || '').toLowerCase();
    const sanitized = base.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    if (sanitized) return sanitized.slice(0, maxLength);
    return (fallback || 'item').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, maxLength) || 'item';
}

function buildChapterFilename(chapterIdx) {
    const chapter = outline[chapterIdx];
    const bookSlug = slugifyForFilename(storyTitle || 'story', 'story');
    const chapterSlug = slugifyForFilename(chapter?.title || `chapter-${chapterIdx + 1}`, `chapter-${chapterIdx + 1}`);
    return `${bookSlug}-${chapterSlug}.wav`;
}

function resetChapterAudioDownload() {
    if (downloadableChapterUrl) {
        try {
            URL.revokeObjectURL(downloadableChapterUrl);
        } catch (e) {
        }
    }
    downloadableChapterUrl = null;
    downloadableChapterFilename = null;
    if (downloadChapterBtn) {
        downloadChapterBtn.classList.add('d-none');
        downloadChapterBtn.disabled = true;
    }
}

function prepareChapterAudioDownload(chapterIdx, buffers) {
    if (!downloadChapterBtn || !buffers || !buffers.length) return;
    if (downloadableChapterUrl) {
        try {
            URL.revokeObjectURL(downloadableChapterUrl);
        } catch (e) {
        }
    }
    const blob = window.RealtimeSpeech.wavBlob(buffers);
    downloadableChapterUrl = URL.createObjectURL(blob);
    downloadableChapterFilename = buildChapterFilename(chapterIdx);
    downloadChapterBtn.classList.remove('d-none');
    downloadChapterBtn.disabled = false;
    logActivity(`💾 Chapter ${chapterIdx + 1} audio ready for download (${downloadableChapterFilename})`);
}

// Reset story (clear outline, chapters, and metadata)
function resetStory() {
    localStorage.removeItem(SAVED_STORY_SELECTION_STORAGE);
    invalidateStoryPlayback();
    outline = [];
    storyTitle = null;
    storySubtitle = null;
    storyDescription = null;
    storyDetails = null;
    bookConcept = {};
    storyCharacters = null;
    selectedIndex = null;
    updateChapterAnchor(null, 'replace');

    renderOutline();
    showMessageInChapterContainer('<div class="placeholder">Story reset. Generate a new outline to start.</div>');

    try {
        localStorage.removeItem(STORY_STATE_STORAGE);
        clearReadingPosition();
        logActivity('🗑️ Story reset - all chapters and outline cleared');
    } catch (e) {
        console.warn('Could not clear story state from storage:', e);
    }
    resetChapterAudioDownload();
    updatePlayButtonState();
}

// A session is busy even while buffering, paused or waiting for chapter text.
function updatePlayButtonState() {
    updateMediaSessionState();
    const session = activePlayback;
    const canReadLocally = isBrowserVoiceMode() && (selectedIndex === null
        ? outline.some(item => item.chapterText) : !!outline[selectedIndex]?.chapterText);
    // Chapter generation (including prefetch) is independent of playback.
    // The playback session can play existing text or await the generation slot.
    // Only generation of a replacement outline needs the existing UI guard.
    const generatingOutline = isGenerating && generatingChapterIndex === null
        && generationRevision === storyRevision;
    playBtn.disabled = !!session || (generatingOutline && !canReadLocally);
    playBtn.textContent = session && !session.paused
        ? (session.phase === 'buffering' ? 'Buffering…' : 'Playing…') : 'Play';
    pauseBtn.disabled = !session;
    pauseBtn.textContent = session?.paused ? 'Resume' : 'Pause';
    window.detailTooltips?.set?.(pauseBtn, session?.paused ? 'Resume at the exact paused audio position' : 'Pause playback without losing the audio position');
    const saved = !session && loadReadingPosition();
    continueBtn.disabled = session ? !session.paused || !outline[session.chapterIdx] : !saved || !outline[saved.chapter];
    window.detailTooltips?.set?.(continueBtn, session?.paused ? 'Restart the current paragraph and continue playing' : 'Continue from the last saved paragraph');
    stopBtn.disabled = !session;
    updateParagraphNavigationState();
}

function isBrowserVoiceMode() {
    return openaiTTSModelSelect.value === BROWSER_TTS_MODEL;
}

function browserVoiceId(voice) {
    return voice.voiceURI || voice.name + ' (' + voice.lang + ')';
}

function availableBrowserVoices() {
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) return [];
    const language = getLanguageCode();
    const matchesLanguage = voice => !language || voice.lang.toLowerCase().split(/[-_]/)[0] === language.toLowerCase();
    // List every browser voice, with local voices and the story language first.
    return Array.from(window.speechSynthesis.getVoices()).sort((a, b) =>
        Number(b.localService) - Number(a.localService) ||
        Number(matchesLanguage(b)) - Number(matchesLanguage(a)) ||
        Number(b.default) - Number(a.default) || a.name.localeCompare(b.name) || a.lang.localeCompare(b.lang));
}

function voiceAvailableOffline(voice) {
    return voice.localService === true;
}

function updatePlaybackVoiceUI() {
    const browserMode = isBrowserVoiceMode();
    const select = openaiVoiceSelect;
    voiceLabel.textContent = browserMode ? 'Browser Voice' : 'OpenAI Voice';
    select.replaceChildren();
    select.disabled = false;
    if (browserMode) {
        const voices = availableBrowserVoices();
        for (const voice of voices) {
            const option = new Option(
                voice.name + ' (' + voice.lang + ') — ' + (voiceAvailableOffline(voice) ? 'Local / offline' : 'Network'),
                browserVoiceId(voice));
            option.disabled = navigator.onLine === false && !voiceAvailableOffline(voice);
            select.add(option);
        }
        const enabled = Array.from(select.options).filter(option => !option.disabled);
        if (!enabled.length) {
            const message = !window.speechSynthesis || !window.SpeechSynthesisUtterance
                ? 'Browser speech synthesis unavailable'
                : voices.length ? 'No local voices available offline' : 'No browser voices available yet';
            select.add(new Option(message, ''));
            select.value = '';
            select.disabled = true;
        } else {
            select.value = enabled.some(option => option.value === browserVoicePreference)
                ? browserVoicePreference : enabled[0].value;
        }
        ttsHelp.textContent = 'Local browser voices work offline for generated chapters. Network voices require internet. WAV download is available only with OpenAI Realtime.';
    } else {
        for (const {value, label} of openAIVoiceOptions) select.add(new Option(label, value));
        select.value = openAIVoiceOptions.some(option => option.value === openAIVoicePreference)
            ? openAIVoicePreference : DEFAULT_REALTIME_VOICE;
        ttsHelp.textContent = 'OpenAI Realtime streams speech over a WebSocket. A complete chapter can be downloaded as WAV.';
    }
    updateVoiceInstructionsUI();
    downloadChapterBtn.classList.toggle('d-none', browserMode || !downloadableChapterUrl);
    downloadChapterBtn.disabled = browserMode || !downloadableChapterUrl;
}

// Preserve the user's current selection when discovering text-generation models.
async function populateModelSelect(select, loadIds, apiKey, preferredDefault, label) {
    if (!select || !apiKey || typeof loadIds !== 'function') return;
    try {
        const ids = await loadIds(apiKey);
        if (!ids.length) return;
        const current = select.value;
        const options = ids.map(id => new Option(id, id));
        if (current && !options.some(option => option.value === current)) {
            options.unshift(new Option(current + ' (not in list)', current));
        }
        select.replaceChildren(...options);
        select.value = current || (ids.includes(preferredDefault) ? preferredDefault : ids[0]);
        logActivity(`Loaded ${ids.length} ${label} from OpenAI`);
    } catch (e) {
        console.warn(`Could not load ${label}:`, e);
        logActivity(`Could not load ${label}, using existing list: ${e.message}`);
    }
}

function refreshModelLists(apiKey = getApiKey()) {
    if (!apiKey || navigator.onLine === false) return;
    // Do not await discovery in startup or block offline playback.
    populateModelSelect(outlineModelSelect, window.StoryGenerator?.fetchChatModels, apiKey, 'gpt-6.3-astra', 'chat models');
    populateModelSelect(chapterModelSelect, window.StoryGenerator?.fetchChatModels, apiKey, 'gpt-6.2-sol', 'chat models');

}

function normalizePlaybackModel(model) {
    return REALTIME_MODELS.includes(model) ? model : BROWSER_TTS_MODEL;
}

function restoreModelSelection(select, storageKey) {
    const saved = localStorage.getItem(storageKey);
    if (!saved) return;
    if (!Array.from(select.options).some(option => option.value === saved)) {
        select.add(new Option(saved, saved));
    }
    select.value = saved;
}

async function loadDefaultPromptsAndExamples() {
    const [outlineTxt, chapterTxt, examplesJson] = await Promise.all([
        fetch('./prompts/outline.md').then(r => r.ok ? r.text() : '').catch(() => ''),
        fetch('./prompts/chapter.md').then(r => r.ok ? r.text() : '').catch(() => ''),
        fetch('./prompts/storyprompt-examples.json').then(r => r.ok ? r.json() : []).catch(() => []),
    ]);
    if (outlineTxt) {
        defaultOutlinePrompt = outlineTxt.trim();
        if (!outlineSystemPromptInput.value) outlineSystemPromptInput.value = defaultOutlinePrompt;
    }
    if (chapterTxt) {
        defaultChapterPrompt = chapterTxt.trim();
        if (!chapterSystemPromptInput.value) chapterSystemPromptInput.value = defaultChapterPrompt;
    }
    if (Array.isArray(examplesJson)) loadedExamples = examplesJson;
    if (storyExamplesSelect) {
        storyExamplesSelect.replaceChildren(
            new Option('(Select an example to fill the story prompt)', ''),
            new Option('Empty prompt', EMPTY_STORY_PROMPT_OPTION)
        );
        for (const example of loadedExamples) {
            storyExamplesSelect.add(new Option(example, example));
        }
    }
    if (!activePlayback && selectedIndex !== null) startBackgroundGenerationAfter(selectedIndex);
}

// Restore local state and register all controls before starting any network work.
// OpenAI calls that actually need a key ask for it at the point of use.
window.addEventListener('DOMContentLoaded', () => {
    logActivity('Application started');
    setupSectionNavigation();
    populateLanguageOptions();
    loadSettings();
    try {
        restoreModelSelection(outlineModelSelect, OUTLINE_MODEL_STORAGE);
        restoreModelSelection(chapterModelSelect, MODEL_STORAGE);
        const savedTTSModel = localStorage.getItem(OPENAI_TTS_MODEL_STORAGE);
        openaiTTSModelSelect.value = normalizePlaybackModel(savedTTSModel);
        if (savedTTSModel && savedTTSModel !== openaiTTSModelSelect.value) {
            localStorage.setItem(OPENAI_TTS_MODEL_STORAGE, openaiTTSModelSelect.value);
        }
        const savedVoice = localStorage.getItem(OPENAI_VOICE_STORAGE);
        openAIVoicePreference = openAIVoiceOptions.some(option => option.value === savedVoice)
            ? savedVoice : DEFAULT_REALTIME_VOICE;
        browserVoicePreference = localStorage.getItem(BROWSER_VOICE_STORAGE) || '';
        const instr = localStorage.getItem(OPENAI_INSTRUCTIONS_STORAGE) || '';
        if (openaiInstructionsTextarea) openaiInstructionsTextarea.value = instr;
        if (openaiInstructionsSelect) {
            const optionExists = Array.from(openaiInstructionsSelect.options).some(opt => opt.value === instr);
            openaiInstructionsSelect.value = optionExists ? instr : '';
        }
        const last = localStorage.getItem(STORY_PROMPT_STORAGE);
        if (last !== null && storyPromptInput) storyPromptInput.value = last;
    } catch (e) {
        console.warn('Could not restore saved preferences:', e);
    }

    const bindModelSave = (select, storageKey, name) => {
        if (!select) return;
        select.addEventListener('change', () => {
            try {
                localStorage.setItem(storageKey, select.value || '');
                logActivity(`${name} model changed to: ${select.value}`);
            } catch (e) { /* storage unavailable */ }
        });
    };
    bindModelSave(outlineModelSelect, OUTLINE_MODEL_STORAGE, 'Outline');
    bindModelSave(chapterModelSelect, MODEL_STORAGE, 'Chapter');

    let promptSaveTimer = null;
    storyExamplesSelect?.addEventListener('change', () => {
        const val = storyExamplesSelect.value;
        if (!val || !storyPromptInput) return;
        clearTimeout(promptSaveTimer);
        const prompt = val === EMPTY_STORY_PROMPT_OPTION ? '' : val;
        storyPromptInput.value = prompt;
        try { localStorage.setItem(STORY_PROMPT_STORAGE, prompt); } catch (e) { /* storage unavailable */ }
        // This is an action picker, so the same example or Empty prompt can
        // be chosen again after editing the prompt.
        storyExamplesSelect.value = '';
    });
    storyPromptInput?.addEventListener('input', () => {
        clearTimeout(promptSaveTimer);
        promptSaveTimer = setTimeout(() => {
            try { localStorage.setItem(STORY_PROMPT_STORAGE, storyPromptInput.value || ''); } catch (e) { /* storage unavailable */ }
        }, 400);
    });

    openaiVoiceSelect.addEventListener('change', () => {
        try {
            if (isBrowserVoiceMode()) {
                browserVoicePreference = openaiVoiceSelect.value;
                localStorage.setItem(BROWSER_VOICE_STORAGE, browserVoicePreference);
            } else {
                openAIVoicePreference = openaiVoiceSelect.value;
                localStorage.setItem(OPENAI_VOICE_STORAGE, openAIVoicePreference);
            }
        } catch (e) { /* storage unavailable */ }
    });
    openaiInstructionsSelect?.addEventListener('change', () => {
        if (shouldUseCustomInstructionsTextarea() && openaiInstructionsTextarea) {
            openaiInstructionsTextarea.value = openaiInstructionsSelect.value || '';
        }
        persistVoiceInstructions();
    });
    openaiInstructionsTextarea?.addEventListener('input', persistVoiceInstructions);
    openaiTTSModelSelect.addEventListener('change', () => {
        if (activePlayback && activePlayback.ttsModel !== openaiTTSModelSelect.value) stopPlayback();
        try { localStorage.setItem(OPENAI_TTS_MODEL_STORAGE, openaiTTSModelSelect.value); } catch (e) { /* storage unavailable */ }
        updatePlaybackVoiceUI();
        if (shouldUseCustomInstructionsTextarea() && openaiInstructionsTextarea && !openaiInstructionsTextarea.value && openaiInstructionsSelect) {
            openaiInstructionsTextarea.value = openaiInstructionsSelect.value || '';
            persistVoiceInstructions();
        }
        updatePlayButtonState();
    });

    window.speechSynthesis?.addEventListener?.('voiceschanged', () => {
        if (isBrowserVoiceMode()) updatePlaybackVoiceUI();
    });
    window.addEventListener('offline', () => {
        if (isBrowserVoiceMode()) updatePlaybackVoiceUI();
        updatePlayButtonState();
    });
    window.addEventListener('online', () => {
        if (isBrowserVoiceMode()) updatePlaybackVoiceUI();
        refreshModelLists();
    });
    autoplayCheckbox?.addEventListener('change', saveSettings);

    updatePlaybackVoiceUI();
    loadStoryState();
    updatePlayButtonState();
    try { setupTextareaAutoResize(); } catch (e) { /* non-fatal */ }
    try { setupChat(); } catch (e) { logError('Chat setup failed', e); }

    loadDefaultPromptsAndExamples().catch(e => console.warn('Could not load prompt files:', e));
    refreshModelLists();
    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.register('./sw.js').catch(e => console.warn('Offline cache unavailable:', e));
    }
});


// Scroll between the nearest title bars above/below the current one. Use the
// actual layout, since the desktop columns may have different card heights and
// stack into a single column on mobile. Title bars on the same level are skipped.
function setupSectionNavigation() {
    const sections = Array.from(document.querySelectorAll('.section-titlebar'), (bar, index) => {
        const heading = bar.querySelector('.card-title');
        heading.tabIndex = -1;

        // Group the existing content without recreating controls or losing their
        // values/event listeners. Every card body starts with its title bar.
        const content = document.createElement('div');
        content.className = 'section-content';
        content.id = 'section-content-' + (index + 1);
        while (bar.nextSibling) content.appendChild(bar.nextSibling);
        bar.after(content);

        const controls = document.createElement('div');
        controls.className = 'section-scroll-controls';
        const buttons = [-1, 1].map(direction => {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = direction < 0 ? '↑' : '↓';
            controls.appendChild(button);
            return {button, direction, target: null};
        });
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'section-collapse-button';
        toggle.setAttribute('aria-controls', content.id);
        controls.appendChild(toggle);
        bar.appendChild(controls);
        setSectionCollapsed(bar, false);
        toggle.addEventListener('click', () => {
            setSectionCollapsed(bar, !content.hidden);
            updateTargets();
        });
        return {bar, heading, buttons};
    });

    const configuration = sections.find(section =>
        section.heading.textContent.trim() === 'Configuration');
    if (configuration) {
        configuration.bar.classList.add('section-titlebar-with-modes');
        const modeControls = document.createElement('div');
        modeControls.className = 'section-mode-controls';

        const storyStorageButton = document.createElement('button');
        storyStorageButton.type = 'button';
        storyStorageButton.textContent = '💾';
        window.detailTooltips?.set?.(storyStorageButton, 'Saved stories');
        storyStorageButton.setAttribute('aria-label', 'Saved stories');
        storyStorageButton.addEventListener('click', openStoryStorageDialog);

        const creationModeButton = document.createElement('button');
        creationModeButton.type = 'button';
        creationModeButton.textContent = 'C';
        window.detailTooltips?.set?.(creationModeButton, 'Creation mode');
        creationModeButton.setAttribute('aria-label', 'Creation mode');
        creationModeButton.addEventListener('click', () => applySectionMode('creation'));

        const playbackModeButton = document.createElement('button');
        playbackModeButton.type = 'button';
        playbackModeButton.textContent = 'P';
        window.detailTooltips?.set?.(playbackModeButton, 'Playback mode');
        playbackModeButton.setAttribute('aria-label', 'Playback mode');
        playbackModeButton.addEventListener('click', () => applySectionMode('playback'));

        const readingModeButton = document.createElement('button');
        readingModeButton.type = 'button';
        readingModeButton.textContent = 'R';
        window.detailTooltips?.set?.(readingModeButton, 'Reading mode');
        readingModeButton.setAttribute('aria-label', 'Reading mode');
        readingModeButton.addEventListener('click', () => applySectionMode('reading'));

        modeControls.append(storyStorageButton, creationModeButton, playbackModeButton, readingModeButton);
        configuration.bar.querySelector('.section-scroll-controls').prepend(modeControls);
    }

    function applySectionMode(mode) {
        for (const section of sections) {
            const title = section.heading.textContent.trim();
            const keepOpen = mode === 'creation'
                ? title !== 'Activity Log'
                : title === 'Outline' || title === 'Chapter' || (mode === 'playback' && title === 'Playback');
            setSectionCollapsed(section.bar, !keepOpen);
        }
        updateTargets();
    }

    function updateTargets() {
        const positions = sections.map(section => {
            const {top, left} = section.bar.getBoundingClientRect();
            return {section, top, left};
        });
        for (const current of positions) {
            for (const control of current.section.buttons) {
                const neighbors = positions.filter(position =>
                    control.direction * (position.top - current.top) > 1);
                // Prefer the nearest vertical heading; break ties by horizontal
                // distance, so aligned headings favor the current column.
                neighbors.sort((a, b) =>
                    Math.abs(a.top - current.top) - Math.abs(b.top - current.top) ||
                    Math.abs(a.left - current.left) - Math.abs(b.left - current.left));
                control.target = neighbors[0]?.section || null;
                const label = control.target
                    ? 'Scroll to ' + control.target.heading.textContent.trim()
                    : control.direction < 0 ? 'No section above' : 'No section below';
                control.button.disabled = !control.target;
                window.detailTooltips?.set?.(control.button, label);
                control.button.setAttribute('aria-label', label);
            }
        }
    }

    for (const section of sections) {
        for (const control of section.buttons) {
            control.button.addEventListener('click', () => {
                updateTargets();
                if (!control.target) return;
                const {heading, bar} = control.target;
                // Focus the destination for keyboard users without adding a hash
                // (the fragment is reserved for chapter navigation).
                heading.focus({preventScroll: true});
                scrollToSection(bar);
            });
        }
    }

    setupSectionSwipeNavigation(sections);
    updateTargets();
    window.addEventListener('resize', updateTargets);
    // Story generation, chapter switching and textarea resizing can all move
    // headings without changing the viewport dimensions.
    if ('ResizeObserver' in window) {
        const observer = new ResizeObserver(updateTargets);
        for (const {bar} of sections) observer.observe(bar.closest('.card'));
    }
}

// A two-finger gesture snaps to exactly one visible title bar or the active
// yellow paragraph. A single finger is never intercepted.
function setupSectionSwipeNavigation(sections) {
    const minDistance = 32;
    const alignmentTolerance = 3;
    let gesture = null;
    let settling = null;
    let settleTimer = null;

    function isExcluded(target) {
        if (!(target instanceof Element)) return true;
        if (!target.closest('main') || target.closest('input, textarea, select, [contenteditable], dialog')) return true;
        const selection = window.getSelection();
        if (selection && !selection.isCollapsed) return true;
        for (let element = target; element && element !== document.body && element !== document.documentElement;
             element = element.parentElement) {
            const overflow = getComputedStyle(element).overflowY;
            if (/^(auto|scroll|overlay)$/.test(overflow) && element.scrollHeight > element.clientHeight + 1) return true;
        }
        return false;
    }

    // Compare document coordinates against the viewport at gesture START:
    // native panning during recognition must not skip the first stop.
    function getSwipeTarget(start, direction) {
        const highlighted = document.querySelector('#chapter-text .chapter-paragraph.tts-highlight');
        const elements = sections.map(({bar}) => bar);
        if (highlighted) elements.push(highlighted);
        const candidates = elements.filter(el => el.getClientRects().length).map(el => {
            const rect = el.getBoundingClientRect();
            const top = rect.top + window.scrollY;
            return {el, top, distance: top - start.startScrollY,
                horizontalDistance: Math.abs(rect.left + rect.width / 2 - start.x)};
        }).filter(candidate => direction * candidate.distance > alignmentTolerance);
        candidates.sort((a, b) => Math.abs(a.distance) - Math.abs(b.distance) ||
            a.horizontalDistance - b.horizontalDistance);
        return candidates[0] || null;
    }

    function align(target) {
        if (!target) return;
        const top = target.el?.isConnected && target.el.getClientRects().length
            ? window.scrollY + target.el.getBoundingClientRect().top : target.top;
        const root = document.scrollingElement || document.documentElement;
        const destination = Math.max(0, Math.min(top, root.scrollHeight - root.clientHeight));
        // Explicitly scroll the page, not an ancestor via scrollIntoView.
        // Instant snapping avoids an animation competing with native touch momentum.
        if (Math.abs(window.scrollY - destination) > 1) {
            window.scrollTo({top: destination, behavior: 'instant'});
        }
    }

    function stopSettling() {
        clearTimeout(settleTimer);
        settling = null;
    }

    function finishGesture() {
        if (gesture?.target) {
            settling = gesture.target;
            align(settling);
            // Some mobile browsers have already committed to native panning by
            // the time the second finger lands. Correct residual inertia briefly.
            clearTimeout(settleTimer);
            settleTimer = setTimeout(stopSettling, 600);
        }
        gesture = null;
    }

    function viewportScale() {
        return window.visualViewport?.scale || 1;
    }

    function zoomChanged() {
        return gesture && Math.abs(viewportScale() - gesture.scale) > 0.02;
    }

    window.visualViewport?.addEventListener('resize', () => {
        if (zoomChanged()) gesture = null;
        if (Math.abs(viewportScale() - 1) > 0.02) stopSettling();
    });
    window.addEventListener('scroll', () => {
        if (zoomChanged()) gesture = null;
        if (gesture?.target) align(gesture.target);
        else if (settling && Math.abs(viewportScale() - 1) <= 0.02) align(settling);
    }, {passive: true});
    window.addEventListener('wheel', stopSettling, {passive: true});
    document.addEventListener('touchstart', event => {
        stopSettling();
        if (event.touches.length > 2) {
            gesture = null;
            return;
        }
        if (gesture || event.touches.length !== 2 || Math.abs(viewportScale() - 1) > 0.02) return;
        const touches = Array.from(event.touches);
        if (touches.some(touch => isExcluded(touch.target))) return;

        // Don't cancel touchstart: doing so prevents native pinch zoom before
        // we can distinguish it from a parallel two-finger swipe.
        gesture = {
            points: touches.map(touch => ({id: touch.identifier, x: touch.clientX, y: touch.clientY})),
            x: (touches[0].clientX + touches[1].clientX) / 2,
            distance: Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY),
            scale: viewportScale(),
            startScrollY: window.scrollY,
            claimed: false,
            fired: false,
            ended: false,
            target: null
        };
    }, {capture: true, passive: true});

    document.addEventListener('touchmove', event => {
        if (!gesture) return;
        if (zoomChanged()) {
            gesture = null;
            return;
        }
        if (gesture.fired || gesture.ended) {
            if (gesture.claimed && event.cancelable) event.preventDefault();
            return;
        }
        if (event.touches.length !== 2) {
            gesture = null;
            return;
        }
        const touches = Array.from(event.touches);
        const movement = gesture.points.map(point => {
            const touch = touches.find(item => item.identifier === point.id);
            return touch ? {dx: touch.clientX - point.x, dy: touch.clientY - point.y} : null;
        });
        if (movement.some(point => !point)) {
            gesture = null;
            return;
        }
        const [first, second] = movement;
        const dx = (first.dx + second.dx) / 2;
        const dy = (first.dy + second.dy) / 2;
        const vertical = Math.abs(dy);
        const relativeChange = Math.hypot(first.dx - second.dx, first.dy - second.dy);
        const separation = Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);

        // A change in finger separation or opposite directions identifies a
        // pinch. Leave it entirely to the browser, including all later moves.
        if (!gesture.claimed && (Math.abs(separation - gesture.distance) > Math.max(6, vertical * 0.35) ||
            (first.dy * second.dy < 0 && relativeChange > 6))) {
            gesture = null;
            return;
        }

        // Claim only clearly parallel vertical motion, as early as possible,
        // before the actual snap threshold. Ambiguous movement remains native.
        if (!gesture.claimed && vertical >= 8 && vertical >= 1.5 * Math.abs(dx) &&
            first.dy * second.dy > 0 && relativeChange <= Math.max(5, vertical * 0.6)) {
            gesture.claimed = true;
        }
        if (!gesture.claimed) return;
        if (event.cancelable) event.preventDefault();
        if (vertical < minDistance || vertical < 1.5 * Math.abs(dx) ||
            first.dy * second.dy <= 0 || relativeChange > Math.max(12, vertical * 0.75)) return;

        gesture.fired = true;
        gesture.target = getSwipeTarget(gesture, dy < 0 ? 1 : -1) || {el: null, top: gesture.startScrollY};
        align(gesture.target);
    }, {capture: true, passive: false});

    document.addEventListener('touchend', event => {
        if (!gesture) return;
        if (!gesture.claimed || zoomChanged()) {
            gesture = null;
            return;
        }
        if (event.cancelable) event.preventDefault();
        if (event.touches.length === 0) finishGesture();
        else gesture.ended = true;
    }, {capture: true, passive: false});
    document.addEventListener('touchcancel', () => {
        if (zoomChanged()) gesture = null;
        else finishGesture();
    }, {capture: true, passive: true});
}

function setSectionCollapsed(bar, collapsed) {
    const content = bar?.nextElementSibling;
    const toggle = bar?.querySelector('.section-collapse-button');
    if (!content?.classList.contains('section-content') || !toggle) return;

    const wasCollapsed = content.hidden;
    content.hidden = collapsed;
    bar.classList.toggle('section-collapsed', collapsed);
    toggle.textContent = collapsed ? '+' : '−';
    toggle.setAttribute('aria-expanded', String(!collapsed));
    const label = (collapsed ? 'Expand ' : 'Collapse ') + bar.querySelector('.card-title').textContent.trim();
    window.detailTooltips?.set?.(toggle, label);
    toggle.setAttribute('aria-label', label);

    // Updates made while a container was hidden cannot scroll or measure it.
    if (wasCollapsed && !collapsed) {
        if (activityLog && content.contains(activityLog)) {
            activityLog.scrollTop = activityLog.scrollHeight;
        }
        const chatLog = content.querySelector('#chat-log');
        if (chatLog) {
            content.querySelectorAll('#chat-input, #chat-log textarea').forEach(fitChatInputToText);
            chatLog.scrollTop = chatLog.scrollHeight;
        }
    }
}

function scrollToSection(target) {
    target?.scrollIntoView({
        block: 'start',
        inline: 'nearest',
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
    });
}

function setupTextareaResize(area, focusedRows, shrink) {
    let shrinkTimer;
    area.addEventListener('focus', () => {
        clearTimeout(shrinkTimer);
        area.rows = focusedRows;
    });
    area.addEventListener('blur', () => {
        clearTimeout(shrinkTimer);
        shrinkTimer = setTimeout(() => {
            if (area.isConnected && document.activeElement !== area) shrink(area);
        }, 500);
    });
}

// Chat textareas use their own focused height and shrink to fit their text.
function setupTextareaAutoResize() {
    document.querySelectorAll('textarea:not([data-no-autoresize])').forEach(area => {
        const originalRows = area.rows;
        setupTextareaResize(area, 10, input => { input.rows = originalRows; });
    });
}

// Chat: the input textarea grows to 5 rows on focus and shrinks to its text length on blur
// The request object is the sole owner of the chat controls and pending reply.
let activeChatRequest = null;
let chatExampleEditor = null;

function fitChatInputToText(area) {
    area.rows = 1;
    const style = getComputedStyle(area);
    const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2;
    const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    const lines = Math.ceil((area.scrollHeight - padding) / lineHeight);
    area.rows = Math.max(1, lines);
}

// Outline as passed to the model by the faked get_story_outline tool call (chapter texts only if requested)
function buildOutlineToolOutput(includeChapterTexts = false) {
    return {
        title: storyTitle || null,
        subtitle: storySubtitle || null,
        ...bookConcept,
        description: storyDescription || null,
        storyDetails: storyDetails || null,
        characters: storyCharacters || null,
        chapters: outline.map(ch => ({
            chaptertitle: ch.title,
            chaptershortdescription: ch.description,
            chapterdetails: ch.details,
            ...(includeChapterTexts ? {chaptertext: ch.chapterText || null} : {})
        }))
    };
}

// Appends a chat message and returns {msg, textEl} (so it can be filled in later).
// User messages are editable textareas; Enter resubmits from that message.
function appendChatMessage(role, text, {pending = false} = {}) {
    const log = document.getElementById('chat-log');
    if (!log) return null;
    const msg = document.createElement('div');
    msg.className = 'chat-msg';
    const roleEl = document.createElement('div');
    roleEl.className = 'chat-msg-role';
    roleEl.textContent = role === 'user' ? 'You' : 'Assistant';
    msg.appendChild(roleEl);
    const entry = {msg, textEl: null};

    if (role === 'user') {
        const area = document.createElement('textarea');
        area.className = 'form-control';
        area.rows = 1;
        area.value = text;
        area.dataset.noAutoresize = '';
        area.dataset.bsTitle = 'Edit your question and press Enter to resubmit it (discards the answers after it)';
        setupTextareaResize(area, 5, fitChatInputToText);
        area.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
                e.preventDefault();
                const edited = area.value.trim();
                if (edited && !activeChatRequest) sendChat(edited, entry);
            }
        });
        entry.textEl = area;
        msg.appendChild(area);
    } else {
        entry.toolsEl = document.createElement('span');
        entry.toolsEl.className = 'chat-tool-calls';
        entry.toolCalls = new Map();
        roleEl.appendChild(entry.toolsEl);
        const textEl = document.createElement('div');
        textEl.textContent = text;
        entry.textEl = textEl;
        msg.appendChild(textEl);
        if (pending) {
            const spinner = document.createElement('div');
            spinner.className = 'spinner-border spinner-border-sm';
            spinner.setAttribute('role', 'status');
            spinner.setAttribute('aria-label', 'Waiting for reply');
            textEl.after(spinner);
            msg.dataset.pending = 'true';
        }
    }

    log.appendChild(msg);
    if (role === 'user') {
        fitChatInputToText(entry.textEl);
        window.detailTooltips?.init(entry.textEl);
    }
    log.scrollTop = log.scrollHeight;
    return entry;
}

function formatChatToolPayload(text) {
    try {
        return JSON.stringify(JSON.parse(text), null, 2);
    } catch {
        return text;
    }
}

function setChatToolResponse(trace, output) {
    trace.pending = output === undefined;
    trace.button.toggleAttribute('data-pending', trace.pending);
    const text = trace.requestText + (trace.pending ? 'Pending…' : formatChatToolPayload(output));
    window.detailTooltips?.set?.(trace.button, text);
}

function showChatToolTrace(entry, call) {
    if (!entry?.msg.isConnected) return;
    let trace = entry.toolCalls.get(call.call_id);
    if (!trace) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'chat-tool-call';
        button.textContent = '🔨';
        button.setAttribute('aria-label', 'Tool call ' + (entry.toolCalls.size + 1) + ' – ' + call.name);
        button.dataset.bsCustomClass = 'story-details-tooltip chat-tool-tooltip';
        button.addEventListener('click', () => button.focus());
        entry.toolsEl.appendChild(button);
        trace = {button, requestText: call.name + '\n\nRequest\n' + formatChatToolPayload(call.arguments) + '\n\nResponse\n'};
        entry.toolCalls.set(call.call_id, trace);
    }
    setChatToolResponse(trace, call.output);
}

// Enables or disables the chat controls while a request is pending
function updateChatControls() {
    const busy = activeChatRequest !== null;
    const input = document.getElementById('chat-input');
    if (input) input.disabled = busy;
    const submitBtn = document.getElementById('chat-submit');
    if (submitBtn) submitBtn.disabled = busy;
    const clearBtn = document.getElementById('chat-clear');
    if (clearBtn) clearBtn.disabled = busy;
    const examples = document.getElementById('chat-examples');
    if (examples) examples.disabled = busy;
    const abortBtn = document.getElementById('chat-abort');
    if (abortBtn) abortBtn.disabled = !busy;
    document.querySelectorAll('#chat-log textarea').forEach(area => { area.disabled = busy; });
}

// Detach immediately rather than waiting for the network promise to settle.
// A cancelled request can no longer update the UI or call story tools.
function cancelChatRequest() {
    const request = activeChatRequest;
    activeChatRequest = null;
    updateChatControls();
    request?.controller.abort();
    return request;
}

function abortChatRequest() {
    const request = cancelChatRequest();
    if (!request) return;
    finishChatMessage(request.pendingReply, 'Aborted', 'Cancelled.');
    logActivity('💬 Chat request aborted');
    document.getElementById('chat-input')?.focus();
}

// A story change must also discard chat messages and invalidate outstanding tool calls.
function resetStoryChat() {
    cancelChatRequest();
    chatExampleEditor = null;
    const log = document.getElementById('chat-log');
    window.detailTooltips?.dispose(log);
    log?.replaceChildren();
    const input = document.getElementById('chat-input');
    if (input) {
        input.value = '';
        input.rows = 1;
    }
}

// Replaces the pending assistant message's spinner with the final text
function finishChatMessage(entry, text, incompleteToolResponse = 'No tool response received.') {
    if (!entry) return;
    for (const trace of entry.toolCalls.values()) {
        if (trace.pending) setChatToolResponse(trace, incompleteToolResponse);
    }
    entry.textEl.textContent = text;
    entry.msg.querySelector('.spinner-border')?.remove();
    delete entry.msg.dataset.pending;
    const log = document.getElementById('chat-log');
    if (log) log.scrollTop = log.scrollHeight;
}

// Chat tools. get_story_outline returns the outline; change_element changes one text field of it.
const CHAT_CHAPTER_FIELDS = {
    chaptertitle: 'title',
    chaptershortdescription: 'description',
    chapterdetails: 'details',
    chaptertext: 'chapterText',
};

// Splits a path like "chapters[0].chaptertitle" into ['chapters', 0, 'chaptertitle']
function parseChatElementPath(path) {
    const tokens = [];
    const re = /([^.[\]]+)|\[(\d+)\]/g;
    let m;
    while ((m = re.exec(path)) !== null) {
        tokens.push(m[2] !== undefined ? Number(m[2]) : m[1]);
    }
    return tokens;
}

// Maps an outline path to the story state field it changes, or null if it is not a text field
function resolveChatElementPath(path, includeChapterTexts) {
    const tokens = parseChatElementPath(path);
    if (tokens.length === 1) {
        if (Object.hasOwn(window.BookOutline?.conceptFields || {}, tokens[0])) {
            const key = tokens[0];
            return {value: bookConcept[key], set: v => { bookConcept[key] = v; }};
        }
        switch (tokens[0]) {
            case 'title': return {value: storyTitle, set: v => { storyTitle = v; }};
            case 'subtitle': return {value: storySubtitle, set: v => { storySubtitle = v; }};
            case 'description': return {value: storyDescription, set: v => { storyDescription = v; }};
            case 'storyDetails': return {value: storyDetails, set: v => { storyDetails = v; }};
            default: return null;
        }
    }
    if (tokens.length === 3 && tokens[0] === 'characters' && typeof tokens[1] === 'number') {
        const item = storyCharacters?.[tokens[1]];
        const key = tokens[2];
        if (!item || !['name', 'description', 'characterDetails'].includes(key)) return null;
        return {value: item[key], set: v => { item[key] = v; }};
    }
    if (tokens.length === 3 && tokens[0] === 'chapters' && typeof tokens[1] === 'number') {
        if (!Object.hasOwn(CHAT_CHAPTER_FIELDS, tokens[2])) return null;
        const key = CHAT_CHAPTER_FIELDS[tokens[2]];
        const item = outline[tokens[1]];
        if (!item || (key === 'chapterText' && !includeChapterTexts)) return null;
        return {
            value: item[key],
            chapterTextIndex: key === 'chapterText' ? tokens[1] : undefined,
            set: v => { item[key] = v; }
        };
    }
    return null;
}

// Save either a full field edit or a targeted replacement.
function writeChatElement(path, target, text) {
    if (target.chapterTextIndex !== undefined && target.chapterTextIndex === activePlayback?.chapterIdx) {
        stopPlayback();
        resetChapterAudioDownload();
    }
    target.set(text);
    saveStoryState();
    renderOutline();
    if (selectedIndex !== null && outline[selectedIndex]) selectOutlineIndex(selectedIndex);
    logActivity(`✏️ Chat changed ${path}`);
}

function applyChatElementChange(path, text, includeChapterTexts) {
    if (typeof path !== 'string' || typeof text !== 'string') {
        return {error: 'path and text must be strings'};
    }
    const target = resolveChatElementPath(path, includeChapterTexts);
    if (!target) {
        return {error: `"${path}" is not an existing text field of the outline`};
    }
    writeChatElement(path, target, text);
    return {ok: true, path};
}

function replaceInChatElement({path, search, replacement, unique}, includeChapterTexts) {
    if (typeof path !== 'string' || typeof search !== 'string' || !search ||
        typeof replacement !== 'string' || typeof unique !== 'boolean') {
        return {error: 'Expected a string path, a nonempty search string, a string replacement, and a boolean unique'};
    }
    const target = resolveChatElementPath(path, includeChapterTexts);
    if (!target) {
        return {error: `"${path}" is not an existing text field of the outline`};
    }
    const original = target.value;
    const first = typeof original === 'string' ? original.indexOf(search) : -1;
    if (first < 0) return {error: 'Search text was not found', path};
    if (unique && original.indexOf(search, first + 1) >= 0) {
        return {error: 'Search text occurs more than once', path};
    }
    const parts = original.split(search);
    writeChatElement(path, target, parts.join(replacement));
    return {ok: true, path, replacements: parts.length - 1};
}

// Answers the tool calls made by the model during a chat request
function handleChatToolCall(name, argsJson, includeChapterTexts) {
    let args;
    try {
        args = JSON.parse(argsJson || '{}');
    } catch {
        return JSON.stringify({error: 'arguments are not valid JSON'});
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
        return JSON.stringify({error: 'arguments must be a JSON object'});
    }
    if (name === 'get_story_outline') {
        return JSON.stringify(buildOutlineToolOutput(includeChapterTexts));
    }
    if (name === 'change_element') {
        return JSON.stringify(applyChatElementChange(args.path, args.text, includeChapterTexts));
    }
    if (name === 'replace_in_element') {
        return JSON.stringify(replaceInChatElement(args, includeChapterTexts));
    }
    return JSON.stringify({error: `unknown tool ${name}`});
}

function setupChat() {
    const form = document.getElementById('chat-form');
    const input = document.getElementById('chat-input');
    const submitBtn = document.getElementById('chat-submit');
    const abortBtn = document.getElementById('chat-abort');
    const examples = document.getElementById('chat-examples');
    if (!form || !input) return;
    updateChatControls();

    setupTextareaResize(input, 5, fitChatInputToText);
    fitChatInputToText(input);

    // Keep the focused textarea expanded until the button's click submits the form.
    submitBtn?.addEventListener('pointerdown', event => {
        const focused = document.activeElement;
        if (event.isPrimary && event.button === 0 && (focused === input || focused === chatExampleEditor)) {
            event.preventDefault();
        }
    });

    examples?.addEventListener('change', () => {
        if (!examples.value || activeChatRequest) return;
        const pastPrompts = document.querySelectorAll('#chat-log textarea');
        const lastPrompt = pastPrompts[pastPrompts.length - 1];
        const editor = input.value ? input : lastPrompt || input;
        editor.value = examples.value;
        chatExampleEditor = editor === input ? null : editor;
        examples.value = '';
        editor.focus();
    });

    // Enter submits, Shift+Enter inserts a newline
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
            e.preventDefault();
            form.requestSubmit();
        }
    });

    abortBtn?.addEventListener('click', abortChatRequest);

    document.getElementById('chat-clear')?.addEventListener('click', () => {
        if (activeChatRequest) return;
        chatExampleEditor = null;
        const log = document.getElementById('chat-log');
        window.detailTooltips?.dispose(log);
        log?.replaceChildren();
        logActivity('💬 Chat cleared');
    });

    form.addEventListener('submit', (event) => {
        event.preventDefault();
        if (activeChatRequest) return;
        const editor = !input.value.trim() && chatExampleEditor?.isConnected ? chatExampleEditor : input;
        const message = editor.value.trim();
        if (!message) return;
        const entry = editor === input ? null : {msg: editor.closest('.chat-msg'), textEl: editor};
        sendChat(message, entry);
    });
}

// Sends one stateless chat request. With existingEntry (an edited user message), the
// messages after it are discarded first; otherwise a new user message is appended.
async function sendChat(message, existingEntry) {
    if (activeChatRequest) return;
    const input = document.getElementById('chat-input');
    const includeTextsBox = document.getElementById('chat-include-texts');

    let apiKey = getApiKey();
    if (!apiKey) {
        apiKey = prompt('Please enter your OpenAI API key (it will be stored in your browser):');
        if (!apiKey) {
            logActivity('Chat cancelled: no API key provided');
            return;
        }
        setApiKey(apiKey);
        refreshModelLists();
    }

    chatExampleEditor = null;
    let userEntry = existingEntry;
    if (userEntry) {
        while (userEntry.msg.nextElementSibling) {
            const followingMessage = userEntry.msg.nextElementSibling;
            window.detailTooltips?.dispose(followingMessage);
            followingMessage.remove();
        }
    } else {
        userEntry = appendChatMessage('user', message);
        if (input) {
            input.value = '';
            fitChatInputToText(input);
        }
    }
    const pendingReply = appendChatMessage('assistant', '', {pending: true});

    const includeChapterTexts = !!includeTextsBox?.checked;
    const controller = new AbortController();
    const request = {controller, pendingReply};
    activeChatRequest = request;
    updateChatControls();
    logActivity('💬 Sending chat message');

    try {
        const reply = await window.StoryGenerator.chatAboutStory(
            apiKey,
            buildOutlineToolOutput(includeChapterTexts),
            message,
            getLanguageCode(),
            // Chapter model when chapter texts are included, outline model otherwise
            (includeChapterTexts ? chapterModelSelect?.value : outlineModelSelect?.value) || null,
            {
                signal: controller.signal,
                includeChapterTexts,
                onToolTrace: call => {
                    if (activeChatRequest !== request || controller.signal.aborted) return;
                    try {
                        showChatToolTrace(pendingReply, call);
                    } catch (error) {
                        console.warn('Could not display a chat tool call:', error);
                    }
                },
                onToolCall: (name, argsJson) => {
                    // Aborting fetch alone cannot prevent an already received tool call.
                    if (activeChatRequest !== request || controller.signal.aborted) {
                        throw new DOMException('Chat cancelled', 'AbortError');
                    }
                    return handleChatToolCall(name, argsJson, includeChapterTexts);
                },
            }
        );
        if (activeChatRequest !== request) return;
        finishChatMessage(pendingReply, reply);
        logActivity('💬 Chat reply received');
    } catch (e) {
        if (activeChatRequest !== request) return;
        if (e?.name === 'AbortError') {
            finishChatMessage(pendingReply, 'Aborted', 'Cancelled.');
            logActivity('💬 Chat request aborted');
        } else {
            finishChatMessage(pendingReply, `Error: ${e.message || String(e)}`);
            logError('Chat request failed', e);
        }
    } finally {
        if (activeChatRequest === request) {
            activeChatRequest = null;
            updateChatControls();
        }
    }
}

// Populate languages available to the generator UI
function populateLanguageOptions() {
    const langs = ['en', 'de', 'es', 'fr'];

    if (languageSelect) {
        const prev = languageSelect.value;
        languageSelect.innerHTML = '';
        const anyOpt = document.createElement('option');
        anyOpt.value = '';
        anyOpt.textContent = 'Any';
        languageSelect.appendChild(anyOpt);
        langs.forEach(l => {
            const opt = document.createElement('option');
            opt.value = l;
            opt.textContent = l;
            languageSelect.appendChild(opt);
        });
        if (prev) languageSelect.value = prev;
        else if (langs.includes('en')) languageSelect.value = 'en';
    }
}

if (languageSelect) {
    languageSelect.addEventListener('change', () => {
        saveSettings();
        if (isBrowserVoiceMode()) updatePlaybackVoiceUI();
    });
}

function showMessageInChapterContainer(html) {
    chapterContainer.innerHTML = html;
}

function showError(msg) {
    showMessageInChapterContainer(`<div class="error">${escapeHtml(msg)}</div>`);
}

function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

function splitTextIntoParagraphs(text) {
    const paragraphs = [];
    if (!text) return paragraphs;

    const separatorRegex = /\r?\n(?:\s*\r?\n)+/g;
    let lastIndex = 0;
    let match;

    while ((match = separatorRegex.exec(text)) !== null) {
        const endIndex = match.index;
        if (endIndex > lastIndex) {
            paragraphs.push({
                start: lastIndex,
                end: endIndex,
                text: text.slice(lastIndex, endIndex)
            });
        }
        lastIndex = match.index + match[0].length;
    }

    if (lastIndex < text.length) {
        paragraphs.push({
            start: lastIndex,
            end: text.length,
            text: text.slice(lastIndex)
        });
    }

    if (!paragraphs.length && text.length) {
        paragraphs.push({start: 0, end: text.length, text});
    }

    return paragraphs;
}

function findParagraphIndexByChar(paragraphs, charIndex) {
    if (!paragraphs || !paragraphs.length) return -1;
    for (let i = 0; i < paragraphs.length; i++) {
        const para = paragraphs[i];
        // Separator whitespace belongs to the preceding paragraph, not the last of the chapter.
        if (charIndex < para.start) return Math.max(0, i - 1);
        if (charIndex >= para.start && charIndex < para.end) {
            return i;
        }
    }
    return paragraphs.length - 1;
}

function wrapTextForHighlighting(text, chapterIdx = null) {
    currentParagraphChapterIdx = typeof chapterIdx === 'number' ? chapterIdx : null;
    currentParagraphs = splitTextIntoParagraphs(text);
    currentHighlightedParagraphIndex = null;

    if (!currentParagraphs.length) {
        return escapeHtml(text || '').replace(/\n/g, '<br/>');
    }

    return currentParagraphs.map((para, index) => {
        const displayText = escapeHtml(para.text.trim()).replace(/\n/g, '<br/>') || '&nbsp;';
        return `<div class="chapter-paragraph" data-paragraph-index="${index}" data-start="${para.start}" data-end="${para.end}">${displayText}</div>`;
    }).join('');
}

function clearTTSHighlights() {
    document.querySelectorAll('#chapter-text .chapter-paragraph.tts-highlight')
        .forEach(el => el.classList.remove('tts-highlight'));
    currentHighlightedParagraphIndex = null;
}

function highlightParagraphForCharIndex(charIndex) {
    if (!currentParagraphs.length || currentParagraphChapterIdx === null) return;
    const paragraphIdx = findParagraphIndexByChar(currentParagraphs, charIndex);
    if (paragraphIdx === -1 || paragraphIdx === currentHighlightedParagraphIndex) return;

    clearTTSHighlights();

    const paragraphEl = document.querySelector(`#chapter-text .chapter-paragraph[data-paragraph-index="${paragraphIdx}"]`);
    if (paragraphEl) {
        paragraphEl.classList.add('tts-highlight');
        currentHighlightedParagraphIndex = paragraphIdx;
        updateParagraphNavigationState();
        if (trackFollow && !isParagraphInView(paragraphEl)) scrollToCurrentParagraph();
    }
}

function highlightPlaybackPosition(session, charIndex) {
    if (!session.isCurrent()) return;
    session.positionChar = charIndex;
    if (currentParagraphChapterIdx === session.chapterIdx) highlightParagraphForCharIndex(charIndex);
}

// Track mode: jump to the paragraph being read and scroll along while it stays on.
// Hand scrolling (wheel, touch, scroll keys, scrollbar) switches it off again.
let trackFollow = false;

function isParagraphInView(el) {
    const r = el.getBoundingClientRect();
    return r.top >= 0 && r.bottom <= window.innerHeight;
}

function scrollToCurrentParagraph() {
    const el = document.querySelector('#chapter-text .chapter-paragraph.tts-highlight');
    if (el) el.scrollIntoView({behavior: 'smooth', block: 'center'});
}

function setTrackFollow(on) {
    trackFollow = on;
    trackBtn.classList.toggle('active', on);
    trackBtn.setAttribute('aria-pressed', String(on));
    if (on) scrollToCurrentParagraph();
}

function disableTrackOnUserScroll() {
    if (!trackFollow) return;
    setTrackFollow(false);
    logActivity('🎯 Track off (scrolled by hand)');
}

trackBtn.addEventListener('click', () => {
    logActivity(trackFollow ? '🎯 Track off' : '🎯 Track on');
    setTrackFollow(!trackFollow);
});

window.addEventListener('wheel', disableTrackOnUserScroll, {passive: true});
window.addEventListener('touchmove', disableTrackOnUserScroll, {passive: true});
window.addEventListener('keydown', e => {
    if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) disableTrackOnUserScroll();
});
// Scrollbar drags land on the document root, not on a page element
window.addEventListener('pointerdown', e => {
    if (e.target === document.documentElement || e.target === document.body) disableTrackOnUserScroll();
});

function normalizeStartCharToParagraph(paragraphs, startChar) {
    if (!paragraphs.length) return 0;
    if (startChar <= paragraphs[0].start) return paragraphs[0].start;
    const idx = findParagraphIndexByChar(paragraphs, startChar);
    if (idx === -1) return paragraphs[paragraphs.length - 1].start;
    return paragraphs[idx].start;
}

// Return the currently selected language code (e.g., 'en', 'de') or null
function getLanguageCode() {
    try {
        const v = (languageSelect && languageSelect.value) || '';
        return v ? v : null;
    } catch (e) {
        return null;
    }
}

// Request a screen wake lock without delaying playback or leaking a lock after Stop.
async function requestWakeLock() {
    if (!activePlayback || !('wakeLock' in navigator) || wakeLock) return;
    if (!wakeLockRequest) {
        wakeLockRequest = (async () => {
            try {
                const lock = await navigator.wakeLock.request('screen');
                if (!activePlayback) {
                    await lock.release();
                    return;
                }
                wakeLock = lock;
                lock.addEventListener('release', () => {
                    if (wakeLock === lock) wakeLock = null;
                });
            } catch (err) {
                console.warn('Could not acquire wake lock:', err);
            }
        })().finally(() => { wakeLockRequest = null; });
    }
    await wakeLockRequest;
}

async function releaseWakeLock() {
    const lock = wakeLock;
    wakeLock = null;
    if (lock) {
        try {
            await lock.release();
        } catch (err) {
            console.warn('Error releasing wake lock:', err);
        }
    }
}

document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && activePlayback) {
        requestWakeLock();
    }
});

// Outline generation
function generateOutline(foreground = true, forPlayback = false) {
    if (isGenerating) return outlineGenerationPromise || Promise.resolve();
    if (!forPlayback) invalidateStoryPlayback();
    const revision = storyRevision;
    generationRevision = revision;
    const controller = new AbortController();
    generationController = controller;
    const promise = performGenerateOutline(foreground, revision, forPlayback, controller.signal);
    outlineGenerationPromise = promise.finally(() => {
        if (generationController !== controller) return;
        generationController = null;
        outlineGenerationPromise = null;
        generationRevision = null;
        isGenerating = false;
        generateOutlineBtn.disabled = false;
        updatePlayButtonState();
        runQueuedPrefetch();
    });
    return outlineGenerationPromise;
}

async function performGenerateOutline(foreground, revision, forPlayback, signal) {
    isGenerating = true;
    updatePlayButtonState();

    let apiKey = getApiKey();
    if (!apiKey) {
        const entered = prompt('OpenAI API key not found. Please enter it:');
        if (entered) setApiKey(entered.trim());
        apiKey = getApiKey();
        if (apiKey) refreshModelLists();
        if (!apiKey) {
            logError('Outline generation cancelled: No API key');
            return;
        }
    }

    const storyPrompt = (storyPromptInput && storyPromptInput.value || '').trim();
    if (!storyPrompt) {
        if (foreground) alert('Please enter the story prompt.');
        logError('Outline generation cancelled: No story prompt');
        return;
    }

    let systemPrompt = (outlineSystemPromptInput.value || '').trim();
    if (!systemPrompt) systemPrompt = 'You are an assistant that returns a numbered outline of chapters for a story. Return each chapter on its own line like "1. Chapter Title - short description".';

    generateOutlineBtn.disabled = true;
    if (foreground) showMessageInChapterContainer('<div class="d-flex align-items-center"><strong>Generating outline…</strong><div class="spinner-border ms-3" role="status" aria-hidden="true"></div></div>');

    const selectedModel = (outlineModelSelect && outlineModelSelect.value) || 'gpt-6.3-astra';
    logActivity(`🎬 Starting outline generation with model: ${selectedModel}`);

    try {
        const languageCode = getLanguageCode();
        const result = await window.StoryGenerator.generateOutline(apiKey, storyPrompt, systemPrompt, languageCode, selectedModel, {signal});
        if (revision !== storyRevision) return;
        // A user could have started reading the old outline while a replacement
        // was in flight. Never let that session continue into the replacement.
        const linkedIndex = outline.length ? null : chapterIndexFromAnchor();
        if (outline.length && activePlayback) stopPlayback();
        resetStoryChat();
        storyTitle = result.title;
        storySubtitle = result.subtitle;
        storyDescription = result.description;
        storyDetails = result.storyDetails;
        bookConcept = BookOutline.readConcept(result);
        storyCharacters = result.characters;
        outline = result.chapters;
        selectedIndex = null;
        clearReadingPosition();
        resetChapterAudioDownload();
        renderOutline();
        if (outline[linkedIndex]) {
            selectOutlineIndex(linkedIndex, false, 'replace');
        } else {
            updateChapterAnchor(null, 'replace');
            if (foreground) showMessageInChapterContainer('<div class="placeholder">Outline generated. Select a chapter to generate it.</div>');
        }
        logActivity(`✅ Outline generated successfully: "${storyTitle}" with ${outline.length} chapters`);
        saveStoryState(); // Save after successful generation
        return outline;
    } catch (err) {
        if (revision !== storyRevision) return;
        console.error(err);
        logError('Outline generation failed', err);
        if (foreground && !forPlayback && !activePlayback) {
            showError('Failed to generate outline: ' + err.message);
        }
        throw err;
    }
}

// wire the UI button
generateOutlineBtn.addEventListener('click', async () => {
    logActivity('📋 Generate Outline button pressed');
    try {
        await generateOutline(true);
    } catch (e) {
        // already shown by generateOutline
    }
});

// New Story button - reset everything
newStoryBtn.addEventListener('click', () => {
    const confirmed = confirm('Are you sure you want to start a new story? This will clear the current outline and all generated chapters.');
    if (confirmed) {
        logActivity('🆕 New Story button pressed');
        resetStory();
    }
});

// Reset Prompts button - reset system prompts to defaults
resetPromptsBtn.addEventListener('click', () => {
    logActivity('🔄 Reset Prompts button pressed');
    // Reset prompts to default values
    if (defaultOutlinePrompt && outlineSystemPromptInput) {
        outlineSystemPromptInput.value = defaultOutlinePrompt;
    }
    if (defaultChapterPrompt && chapterSystemPromptInput) {
        chapterSystemPromptInput.value = defaultChapterPrompt;
    }
    logActivity('✅ System prompts reset to defaults');
});

// Chapter URL fragments are one-based; internal chapter indices are zero-based.
function chapterIndexFromAnchor() {
    const match = /^#([1-9]\d*)$/.exec(window.location.hash);
    if (!match) return null;
    const chapter = Number(match[1]);
    return Number.isSafeInteger(chapter) ? chapter - 1 : null;
}

function updateChapterAnchor(idx, mode = 'push') {
    const hash = idx === null ? '' : '#' + (idx + 1);
    // Rendering the same chapter again (e.g. after generation), or following
    // an existing history entry, must not create another history entry.
    if (window.location.hash === hash) return;
    const url = new URL(window.location.href);
    url.hash = hash;
    try {
        if (mode === 'replace') window.history.replaceState(window.history.state, '', url.href);
        else window.history.pushState(window.history.state, '', url.href);
    } catch (error) {
        console.warn('Could not update chapter URL:', error);
    }
}

// Use the same switching behavior for outline clicks and browser navigation.
function navigateToChapter(idx) {
    if (!outline[idx]) return;
    if (activePlayback) {
        if (activePlayback.chapterIdx !== idx) startPlayback(idx);
    } else {
        selectOutlineIndex(idx);
    }
}

function handleChapterLocationChange() {
    if (!window.location.hash) {
        if (selectedIndex === null && !activePlayback) return;
        stopPlayback();
        selectedIndex = null;
        updatePlayButtonState();
        currentParagraphs = [];
        currentParagraphChapterIdx = null;
        renderOutline();
        if (outline.length) {
            showMessageInChapterContainer('<div class="placeholder">Select a chapter to generate or play.</div>');
            saveStoryState();
        }
        return;
    }

    // A deep link may arrive before an outline has been loaded or generated.
    if (!outline.length) return;
    const idx = chapterIndexFromAnchor();
    if (!outline[idx]) {
        // Ignore invalid/out-of-range chapters and keep the current selection.
        updateChapterAnchor(selectedIndex, 'replace');
        return;
    }

    // Browsers may fire both popstate and hashchange for the same traversal.
    if (idx === selectedIndex && (!activePlayback || activePlayback.chapterIdx === idx)) return;
    navigateToChapter(idx); // The fragment already matches; no pushState.
}

window.addEventListener('popstate', handleChapterLocationChange);
window.addEventListener('hashchange', handleChapterLocationChange);

function renderOutline() {
    window.detailTooltips?.dispose(storySchemeContainer);
    window.detailTooltips?.dispose(outlineList);
    if (storySchemeContainer) storySchemeContainer.innerHTML = '';
    outlineList.innerHTML = '';

    const conceptDisclosure = window.BookOutline?.conceptDisclosure(bookConcept, escapeHtml) || '';
    const hasStoryScheme = storyTitle || storySubtitle || storyDescription || storyDetails || conceptDisclosure ||
        (storyCharacters && storyCharacters.length);
    if (storySchemeContainer && hasStoryScheme) {
        const metadataDiv = document.createElement('div');
        metadataDiv.className = 'list-group-item';
        metadataDiv.style.backgroundColor = '#f8f9fa';

        let metadataHtml = '';
        if (storyTitle) {
            metadataHtml += `<h5 class="mb-1">${escapeHtml(storyTitle)}</h5>`;
        }
        if (storySubtitle) {
            metadataHtml += `<h6 class="mb-2 text-muted">${escapeHtml(storySubtitle)}</h6>`;
        }
        metadataDiv.innerHTML = metadataHtml;
        if (storyDescription) {
            const description = document.createElement('p');
            description.className = 'mb-2';
            description.textContent = storyDescription;
            if (storyDetails) {
                description.dataset.bsTitle = storyDetails;
                description.dataset.bsCustomClass = 'story-details-tooltip';
                description.tabIndex = 0;
            }
            metadataDiv.appendChild(description);
        }
        if (storyDetails) {
            const details = document.createElement('details');
            details.innerHTML = '<summary>Full story details</summary><div class="story-details-text"></div>';
            details.lastElementChild.textContent = storyDetails;
            metadataDiv.appendChild(details);
        }
        metadataDiv.insertAdjacentHTML('beforeend', conceptDisclosure);
        if (storyCharacters && storyCharacters.length) {
            const charactersDiv = document.createElement('div');
            charactersDiv.className = 'mt-2';
            charactersDiv.innerHTML = '<strong>Main Characters:</strong><ul class="mb-0 mt-1"></ul>';
            const list = charactersDiv.querySelector('ul');
            storyCharacters.forEach(char => {
                const item = document.createElement('li');
                item.innerHTML = `<strong>${escapeHtml(char.name)}</strong>: ${escapeHtml(char.description)}`;
                if (char.characterDetails) {
                    item.dataset.bsTitle = char.characterDetails;
                    item.tabIndex = 0;
                }
                list.appendChild(item);
            });
            metadataDiv.appendChild(charactersDiv);
        }

        storySchemeContainer.appendChild(metadataDiv);
        window.detailTooltips?.init(storySchemeContainer);
    } else if (storySchemeContainer) {
        storySchemeContainer.innerHTML =
            '<div class="list-group-item placeholder">Generate an outline to see the story scheme.</div>';
    }

    if (!outline.length) {
        const div = document.createElement('div');
        div.className = 'list-group-item placeholder';
        div.textContent = 'No outline yet. Generate one to start.';
        outlineList.appendChild(div);
        return;
    }

    outline.forEach((item, idx) => {
        const el = document.createElement('button');
        el.type = 'button';
        el.id = String(idx + 1); // Native one-based chapter anchor.
        el.className = 'list-group-item list-group-item-action';
        el.innerHTML = `<strong>${idx + 1}. ${escapeHtml(item.title)}</strong><div class="small text-muted">${escapeHtml(item.description)}</div>`;
        if (item.details) el.dataset.bsTitle = item.details;
        el.addEventListener('click', () => navigateToChapter(idx));
        outlineList.appendChild(el);
    });
    window.detailTooltips?.init(outlineList);
}
function selectOutlineIndex(idx, prefetch = true, historyMode = 'push') {
    if (!outline[idx]) return;
    const selectionChanged = selectedIndex !== idx;
    selectedIndex = idx;
    updateChapterAnchor(idx, historyMode);
    if (selectionChanged) saveStoryState();
    // highlight selection - account for metadata div at index 0 if present
    Array.from(outlineList.children).forEach((c, i) => {
        // Chapter at index 'idx' in outline array is at the same DOM index
        c.classList.toggle('active', i === idx);
    });

    const item = outline[idx];
    updatePlayButtonState();
    if (item.chapterText) {
        // Use word wrapping for highlighting support
        const wrappedText = wrapTextForHighlighting(item.chapterText, idx);
        showMessageInChapterContainer(`<h4>${escapeHtml(item.title)}</h4><div id="chapter-text">${wrappedText}</div>`);
        if (activePlayback?.chapterIdx === idx) highlightPlaybackPosition(activePlayback, activePlayback.positionChar);
        // A chapter is displayed: generate the next one in the background if it doesn't exist yet
        if (prefetch && !isGeneratingWholeStory) startBackgroundGenerationAfter(idx);
    } else {
        showMessageInChapterContainer(`<h4>${escapeHtml(item.title)}</h4><div class="placeholder">No chapter generated yet. Click "Generate Selected Chapter".</div><p class="small text-muted">${escapeHtml(item.description)}</p>`);
    }
}

if (chapterContainer) {
    chapterContainer.addEventListener('dblclick', (event) => {
        const paragraphEl = event.target.closest('.chapter-paragraph');
        if (!paragraphEl) return;
        if (selectedIndex === null) return;
        const chapter = outline[selectedIndex];
        if (!chapter || !chapter.chapterText) return;

        const startChar = parseInt(paragraphEl.dataset.start || '0', 10) || 0;
        logActivity(`🎯 Starting playback from paragraph in chapter ${selectedIndex + 1} (char ${startChar})`);

        startPlayback(selectedIndex, startChar);
    });
}

// Chapter generation
generateChapterBtn.addEventListener('click', async () => {
    if (selectedIndex === null) {
        alert('Please select a chapter from the outline first.');
        logActivity('❌ Generate chapter failed: No chapter selected');
        return;
    }
    logActivity(`📝 Generate Selected Chapter button pressed for chapter ${selectedIndex + 1}`);
    if (activePlayback?.chapterIdx === selectedIndex) stopPlayback();
    try {
        await generateChapter(selectedIndex, true);
    } catch (err) {
        // generateChapter already reports the failure.
    }
});

generateNextBgBtn.addEventListener('click', async () => {
    if (!outline.length) {
        alert('No outline available. Generate one first.');
        logActivity('❌ Generate next in background failed: No outline');
        return;
    }
    const next = outline.findIndex((o) => !o.chapterText);
    if (next === -1) {
        alert('All chapters already generated.');
        logActivity('ℹ️ All chapters already generated');
        return;
    }
    logActivity(`🔄 Generate Next in Background button pressed for chapter ${next + 1}`);
    // start background generation
    generateChapter(next, false).catch(err => {
        console.error('Background generation failed', err);
        logError(`Background generation of chapter ${next + 1} failed`, err);
    });
});

if (generateWholeStoryBtn) {
    generateWholeStoryBtn.addEventListener('click', async () => {
        if (isGeneratingWholeStory) return;
        if (!outline.length) {
            alert('No outline available. Generate one first.');
            logActivity('❌ Generate whole story failed: No outline');
            return;
        }
        const revision = storyRevision;
        const chaptersToGenerate = outline
            .map((chapter, idx) => (!chapter || chapter.chapterText ? null : idx))
            .filter(idx => idx !== null);
        if (!chaptersToGenerate.length) {
            alert('All chapters are already generated.');
            logActivity('ℹ️ Generate whole story skipped: All chapters done');
            return;
        }

        logActivity('📚 Generate Whole Story button pressed');
        setWholeStoryGenerationState(true);
        if (!activePlayback) showMessageInChapterContainer('<div class="d-flex align-items-center"><strong>Generating all chapters…</strong><div class="spinner-border ms-3" role="status" aria-hidden="true"></div></div>');

        try {
            for (const idx of chaptersToGenerate) {
                while (revision === storyRevision) {
                    if (isGenerating) {
                        await (chapterGenerationPromise || outlineGenerationPromise);
                    } else {
                        const requested = activePlayback?.chapterIdx;
                        if (requested === idx || !outline[requested] || outline[requested].chapterText) break;
                        await generateChapter(requested, true);
                        if (revision === storyRevision && !outline[requested].chapterText) {
                            throw new Error('Requested playback chapter was not generated');
                        }
                    }
                }
                if (revision !== storyRevision) return;
                if (!outline[idx].chapterText) await generateChapter(idx, !activePlayback);
                if (revision !== storyRevision) return;
                if (!outline[idx].chapterText) throw new Error('Chapter generation did not complete');
            }
            logActivity('🎉 Whole story generation completed');
        } catch (err) {
            if (revision !== storyRevision) return;
            console.error('Whole story generation failed', err);
            logError('Whole story generation failed', err);
            if (revision === storyRevision && !activePlayback) showError('Whole story generation failed: ' + err.message);
        } finally {
            if (revision === storyRevision) {
                setWholeStoryGenerationState(false);
                if (!activePlayback && selectedIndex !== null && outline[selectedIndex]?.chapterText) {
                    selectOutlineIndex(selectedIndex);
                }
            }
        }
    });
}

function generateChapter(idx, foreground = true, options = {}) {
    // If this exact chapter is already being generated, return the existing promise
    if (generationRevision === storyRevision && generatingChapterIndex === idx && chapterGenerationPromise) {
        logActivity(`⏳ Chapter ${idx + 1} generation already in progress, waiting...`);
        return chapterGenerationPromise;
    }

    if (isGenerating) {
        logActivity(`⚠️ Another chapter is being generated, please wait...`);
        return Promise.resolve();
    }

    const revision = storyRevision;
    const item = outline[idx];
    if (!item) return Promise.resolve();
    isGenerating = true;
    generatingChapterIndex = idx;
    generationRevision = revision;
    const controller = new AbortController();
    generationController = controller;
    updatePlayButtonState();

    // Create the generation promise
    chapterGenerationPromise = Promise.resolve().then(async () => {
        if (revision !== storyRevision) return;
        let apiKey = getApiKey();
        if (!apiKey) {
            const entered = prompt('OpenAI API key not found. Please enter it:');
            if (entered) setApiKey(entered.trim());
            apiKey = getApiKey();
            if (apiKey) refreshModelLists();
            if (!apiKey) {
                logError('Chapter generation cancelled: No API key');
                return;
            }
        }

        let systemPrompt = (chapterSystemPromptInput.value || '').trim();
        if (!systemPrompt) systemPrompt = 'You are an assistant that expands a chapter description into a full chapter. Keep it vivid and engaging.';

        const selectedModel = (chapterModelSelect && chapterModelSelect.value) || 'gpt-6.2-sol';
        const mode = foreground ? 'foreground' : 'background';
        const hasText = chapter => typeof chapter?.chapterText === 'string' && !!chapter.chapterText.trim();
        const missing = outline.slice(0, idx).filter(chapter => !hasText(chapter)).length;
        if (missing) logActivity(`📚 Generating ${missing} missing preceding chapter(s) before chapter ${idx + 1}`);

        if (foreground && (!activePlayback || activePlayback.chapterIdx === idx)) {
            showMessageInChapterContainer('<div class="d-flex align-items-center"><strong>Generating chapter…</strong><div class="spinner-border ms-3" role="status" aria-hidden="true"></div></div>');
        }

        let currentIdx = idx;
        try {
            const languageCode = getLanguageCode();
            const storyPrompt = (storyPromptInput && storyPromptInput.value || '').trim();
            const bookMetadata = {
                title: storyTitle,
                subtitle: storySubtitle,
                description: storyDescription,
                storyDetails,
                ...bookConcept,
                characters: storyCharacters
            };

            // Hold the generation slot for the entire sequence. Even a direct
            // request for a later chapter must first fill gaps in story order.
            // Existing predecessors are reused; the requested chapter is generated
            // (or regenerated) as before. Persist each success independently.
            let resp;
            for (currentIdx = 0; currentIdx <= idx; currentIdx++) {
                if (revision !== storyRevision || outline[idx] !== item || controller.signal.aborted) return;
                const current = outline[currentIdx];
                if (!current) throw new Error(`Missing outline entry for chapter ${currentIdx + 1}`);
                if (currentIdx < idx && hasText(current)) continue;
                const priorChapters = outline.slice(0, currentIdx);
                if (priorChapters.some(chapter => !hasText(chapter))) {
                    throw new Error('A preceding chapter is missing; retry generation');
                }
                logActivity(`📝 Starting chapter generation (${mode}): ${currentIdx + 1}. "${current.title}" with model: ${selectedModel}`);
                resp = await window.StoryGenerator.generateChapter(
                    apiKey,
                    current,
                    systemPrompt,
                    priorChapters,
                    storyPrompt,
                    languageCode,
                    bookMetadata,
                    selectedModel,
                    {signal: controller.signal}
                );

                if (revision !== storyRevision || outline[idx] !== item ||
                    outline[currentIdx] !== current || controller.signal.aborted) return;
                if (typeof resp !== 'string' || !resp.trim()) throw new Error('Generated chapter text is empty');
                // A concurrent story edit must not introduce a gap while the
                // request is in flight.
                if (outline.slice(0, currentIdx).some(chapter => !hasText(chapter))) {
                    throw new Error('A preceding chapter was removed during generation; retry generation');
                }
                current.chapterText = resp;
                if (selectedIndex === currentIdx && (!activePlayback || activePlayback.chapterIdx === currentIdx)) {
                    selectOutlineIndex(currentIdx); // also queues prefetch of the next chapter
                }
                logActivity(`✅ Chapter ${currentIdx + 1} generated successfully (${mode}): "${current.title}"`);
                saveStoryState();
            }
            return resp;
        } catch (err) {
            if (revision !== storyRevision) return;
            console.error(err);
            logError(`Chapter ${currentIdx + 1} generation failed (${mode})`, err);
            if (foreground && !options.forPlayback && selectedIndex === idx && !activePlayback) {
                showError('Failed to generate chapter: ' + err.message);
            }
            throw err;
        }
    }).finally(() => {
        if (generationController !== controller) return;
        generationController = null;
        isGenerating = false;
        generatingChapterIndex = null;
        chapterGenerationPromise = null;
        generationRevision = null;
        updatePlayButtonState();
        runQueuedPrefetch();
    });

    return chapterGenerationPromise;
}

// All entry points operate on the same session, including double-click and media keys.
playBtn.addEventListener('click', () => {
    if (activePlayback || playBtn.disabled) return;
    logActivity('▶️ Play button pressed');
    startPlayback(selectedIndex);
});

continueBtn.addEventListener('click', () => {
    if (continueBtn.disabled) return;
    const session = activePlayback;
    if (session?.paused) {
        // Unlike Resume, restart from the beginning of the marked paragraph.
        const position = getMarkedPlaybackPosition(session);
        if (position) {
            logActivity('⏩ Restarting the current paragraph');
            startPlayback(position.chapter, position.char);
        }
    } else if (!session) {
        const position = loadReadingPosition();
        if (position && outline[position.chapter]) {
            logActivity('⏩ Continuing from the saved reading position');
            startPlayback(position.chapter, position.char);
        }
    }
});

previousParagraphBtn.addEventListener('click', () => navigatePlaybackParagraph(-1));
nextParagraphBtn.addEventListener('click', () => navigatePlaybackParagraph(1));
pauseBtn.addEventListener('click', togglePlaybackPause);
stopBtn.addEventListener('click', () => {
    logActivity('⏹️ Stop button pressed');
    stopPlayback();
});

function setupMediaSession() {
    if ('mediaSession' in navigator) {
        const ms = navigator.mediaSession;
        // The standard actions are separate play and pause (not playpause).
        // Each is idempotent and uses the same state as the on-screen buttons.
        for (const [action, handler] of Object.entries({
            play: () => setPlaybackPaused(false),
            pause: () => setPlaybackPaused(true),
            stop: () => stopPlayback()
        })) {
            try {
                ms.setActionHandler(action, () => {
                    if (!activePlayback) return;
                    logActivity('🎧 Media control: ' + action);
                    handler();
                });
            } catch (e) { /* unsupported media action */ }
        }
    }

    // Some browsers deliver keyboard/headset controls as key events instead.
    document.addEventListener('keydown', event => {
        if (!activePlayback || event.defaultPrevented || event.repeat) return;
        const handlers = {
            MediaPlayPause: togglePlaybackPause,
            MediaPlay: () => setPlaybackPaused(false),
            MediaPause: () => setPlaybackPaused(true),
            MediaStop: () => stopPlayback()
        };
        if (!Object.hasOwn(handlers, event.key)) return;
        event.preventDefault();
        logActivity('🎧 Media key: ' + event.key);
        handlers[event.key]();
    });
}

function updateMediaSessionState() {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const session = activePlayback;
    if (!session) {
        ms.playbackState = 'none';
        ms.metadata = null;
        return;
    }
    const title = outline[session.chapterIdx]?.title || storyTitle || 'Dreamweaver Talespin';
    const album = storyTitle || 'Dreamweaver Talespin';
    if (typeof MediaMetadata !== 'undefined' && (!ms.metadata || ms.metadata.title !== title || ms.metadata.album !== album)) {
        try {
            ms.metadata = new MediaMetadata({title, artist: 'Dreamweaver Talespin', album});
        } catch (e) { /* optional metadata */ }
    }
    ms.playbackState = session.paused ? 'paused' : 'playing';
}

setupMediaSession();

// Restore the original button label once, even if copied repeatedly.
const clipboardFeedbackTimers = new WeakMap();
function showClipboardFeedback(button, originalLabel, originalClass) {
    clearTimeout(clipboardFeedbackTimers.get(button));
    button.textContent = '✓ Copied to clipboard!';
    button.classList.replace(originalClass, 'btn-success');
    clipboardFeedbackTimers.set(button, setTimeout(() => {
        button.textContent = originalLabel;
        button.classList.replace('btn-success', originalClass);
        clipboardFeedbackTimers.delete(button);
    }, 2000));
}

// Copy whole story to clipboard
copyStoryBtn.addEventListener('click', async () => {
    logActivity('📋 Copy Whole Story button pressed');

    if (!outline.length) {
        alert('No story to copy. Generate an outline first.');
        logActivity('❌ Copy failed: No outline available');
        return;
    }

    // Build the complete story text
    let storyText = '';

    // Add title and metadata if available
    if (storyTitle) {
        storyText += `${storyTitle}\n`;
        if (storySubtitle) {
            storyText += `${storySubtitle}\n`;
        }
        storyText += '\n';
    }

    if (storyDescription) {
        storyText += `${storyDescription}\n\n`;
    }

    if (storyCharacters && storyCharacters.length) {
        storyText += 'Main Characters:\n';
        storyCharacters.forEach(char => {
            storyText += `• ${char.name}: ${char.description}\n`;
        });
        storyText += '\n';
    }

    storyText += '═'.repeat(60) + '\n\n';

    // Add all chapters
    let chaptersWithText = 0;
    outline.forEach((chapter, idx) => {
        storyText += `Chapter ${idx + 1}: ${chapter.title}\n\n`;
        if (chapter.chapterText) {
            storyText += `${chapter.chapterText}\n\n`;
            storyText += '─'.repeat(60) + '\n\n';
            chaptersWithText++;
        } else {
            storyText += `[Not yet generated]\n\n`;
            storyText += '─'.repeat(60) + '\n\n';
        }
    });

    // Copy to clipboard
    try {
        await navigator.clipboard.writeText(storyText);
        logActivity(`✅ Story copied to clipboard (${chaptersWithText}/${outline.length} chapters generated)`);

        showClipboardFeedback(copyStoryBtn, 'Copy Whole Story', 'btn-outline-secondary');
    } catch (err) {
        console.error('Failed to copy to clipboard:', err);
        logError('Failed to copy story to clipboard', err);
        alert('Failed to copy to clipboard. Please check browser permissions.');
    }
});

if (exportStoryBtn) {
    exportStoryBtn.addEventListener('click', async () => {
        logActivity('📤 Export Story Data button pressed');
        try {
            const payload = buildStoryExportPayload();
            const json = JSON.stringify(payload, null, 2);
            await navigator.clipboard.writeText(json);
            const chapters = payload.storyState && Array.isArray(payload.storyState.outline)
                ? payload.storyState.outline.length
                : 0;
            logActivity(`✅ Exported story data to clipboard (${chapters} outline entries)`);
            showClipboardFeedback(exportStoryBtn, 'Export Story Data', 'btn-outline-primary');
            alert('The story data has been copied to the clipboard.');
        } catch (err) {
            logError('Failed to export story data', err);
            alert('Failed to copy the export JSON to the clipboard. Please check browser permissions.');
        }
    });
}

// Transfer the Export Story Data payload between the SPA and the story server.
const transferDialog = document.getElementById('story-transfer-dialog');
const transferForm = document.getElementById('story-transfer-form');
const transferURL = document.getElementById('story-transfer-url');
const transferKey = document.getElementById('story-transfer-key');
const transferId = document.getElementById('story-transfer-id');
const transferSubmit = document.getElementById('story-transfer-upload');
const transferClose = document.getElementById('story-transfer-close');
const transferStatus = document.getElementById('story-transfer-status');
const transferLink = document.getElementById('story-transfer-link');
let transferInProgress = false;
let transferMode = 'upload';
let savedTransferKey = '';
let transferTokenOrigin = '';

function refreshUploadToken() {
    let origin = '';
    try { origin = new URL(transferURL.value.trim()).origin; } catch {}
    if (origin === transferTokenOrigin) return;
    transferTokenOrigin = origin;
    transferKey.value = origin ? storyAdminToken.get(origin) : '';
}

function persistTransferSettings() {
    if (transferMode === 'load') savedTransferKey = transferKey.value;
    try {
        localStorage.setItem(STORY_SERVER_STORAGE, JSON.stringify({
            url: transferURL.value.trim(),
            key: savedTransferKey,
            id: transferId.value.trim()
        }));
    } catch (error) {
        logActivity('⚠️ Story server settings could not be saved in local storage');
    }
}

function openTransferDialog(mode) {
    transferMode = mode;
    const loading = mode === 'load';
    let saved = {};
    try {
        saved = JSON.parse(localStorage.getItem(STORY_SERVER_STORAGE) || '{}') || {};
    } catch (error) { /* allow entering fresh settings */ }
    // When the SPA is served by the story server, default to the same origin.
    transferURL.value = saved.url || (window.location.pathname.startsWith('/weaver/') ? window.location.origin : '');
    savedTransferKey = saved.key || '';
    transferKey.value = loading ? savedTransferKey : '';
    transferTokenOrigin = '';
    if (!loading) refreshUploadToken();
    transferKey.required = !loading;
    transferId.value = saved.id || (storyTitle || '').normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    transferStatus.textContent = '';
    transferLink.hidden = true;
    transferLink.removeAttribute('href');
    document.getElementById('story-transfer-title').textContent = loading ? 'Load from Server' : 'Transfer to Server';
    transferKey.labels[0].textContent = loading ? 'Server key (if configured)' : 'Admin token';
    document.getElementById('story-transfer-storage-help').textContent = loading
        ? 'The URL, story ID, and server key are saved in this browser.'
        : 'The URL, story ID, and verified admin token are saved in this browser.';
    const help = document.getElementById('story-transfer-help');
    if (help) {
        help.textContent = loading ? 'Loading replaces the current story in the editor.'
            : 'Uploading creates a new story on the server. Existing IDs cannot be overwritten.';
    }
    transferSubmit.textContent = loading ? 'Load story' : 'Upload';
    transferDialog.showModal();
}

document.getElementById('transfer-story-btn')?.addEventListener('click', () => openTransferDialog('upload'));
document.getElementById('load-server-story-btn')?.addEventListener('click', () => openTransferDialog('load'));
for (const input of [transferURL, transferKey, transferId]) {
    input.addEventListener('input', persistTransferSettings);
}
transferURL.addEventListener('input', () => {
    if (transferMode === 'upload') refreshUploadToken();
});
transferClose.addEventListener('click', () => transferDialog.close());
transferDialog.addEventListener('close', () => { transferKey.value = ''; });
transferDialog.addEventListener('cancel', event => {
    if (transferInProgress) event.preventDefault();
});

transferForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (transferInProgress) return;
    const loading = transferMode === 'load';
    transferLink.hidden = true;
    transferLink.removeAttribute('href');
    transferStatus.textContent = '';
    let endpoint, serverOrigin;
    const id = transferId.value.trim();
    try {
        const base = new URL(transferURL.value.trim());
        if (!['https:', 'http:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
            throw new Error('Enter an HTTP(S) server base URL without credentials, query or fragment.');
        }
        if (base.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)) {
            throw new Error('Use HTTPS for the server to protect the credentials and story data.');
        }
        if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id)) {
            throw new Error('Use letters, numbers, hyphens and underscores for the story ID.');
        }
        if (!loading) {
            refreshUploadToken();
            if (!transferKey.value.trim()) throw new Error('Enter the admin token for this server.');
        }
        serverOrigin = base.origin;
        endpoint = base.href.replace(/\/+$/, '') + '/stories/' + encodeURIComponent(id);
    } catch (error) {
        transferStatus.textContent = error.message;
        return;
    }

    persistTransferSettings();
    transferInProgress = true;
    const controls = [transferURL, transferKey, transferId, transferSubmit, transferClose];
    for (const control of controls) {
        control.disabled = true;
    }
    transferStatus.textContent = loading ? 'Loading story…' : 'Uploading story…';
    logActivity(loading ? '📥 Loading story from server' : '📤 Transferring story to server');
    const controller = new AbortController();
    let timeout;
    // Do not rely on fetch (or response.json()) settling when its signal is aborted.
    const deadline = new Promise((_, reject) => {
        timeout = setTimeout(() => {
            reject(new DOMException('Story transfer timed out', 'TimeoutError'));
            controller.abort();
        }, 60000);
    });
    try {
        const headers = {};
        const token = loading ? transferKey.value : transferKey.value.trim();
        if (token) headers[loading ? 'X-Story-Import-Token' : 'X-Story-Admin-Token'] = token;
        const options = {
            method: loading ? 'GET' : 'POST',
            headers,
            credentials: 'omit',
            redirect: 'error',
            signal: controller.signal,
            cache: 'no-store'
        };
        if (!loading) {
            headers['Content-Type'] = 'application/json';
            options.body = JSON.stringify(buildStoryExportPayload());
        }
        const response = await Promise.race([
            fetch(loading ? endpoint + '/export.json' : endpoint, options),
            deadline
        ]);
        if (!loading && token) {
            storyAdminToken.update(response, token, serverOrigin);
            if (response.status === 401) transferKey.value = '';
        }
        if (!response.ok) {
            let message = (loading ? 'Load' : 'Upload') + ' failed (HTTP ' + response.status + ').';
            if (response.status === 401) message = loading ? 'The server rejected the key.' : 'The server rejected the admin token.';
            if (!loading && response.status === 403) message = 'Uploads are disabled on this server.';
            if (loading && response.status === 404) message = 'Story not found. Check the story ID and server URL.';
            if (!loading && response.status === 409) message = 'A story with this ID already exists. Choose a different ID.';
            transferStatus.textContent = message;
            logActivity('❌ Story transfer: ' + message);
            return;
        }
        if (loading) {
            const payload = await Promise.race([response.json().catch(() => null), deadline]);
            if (!isServerStoryExport(payload)) {
                transferStatus.textContent = 'The server did not return valid story data.';
                return;
            }
            applyImportedStoryData(payload, {prefetch: false, reportMissingSettings: false});
            logActivity('✅ Story loaded from server');
            transferDialog.close();
            return;
        }
        transferStatus.textContent = '✓ Story uploaded successfully.';
        transferLink.href = endpoint + '/index.html';
        transferLink.hidden = false;
        logActivity('✅ Story uploaded to server');
    } catch (error) {
        const message = error?.name === 'TimeoutError'
            ? (loading ? 'Loading the story timed out. Please try again.'
                : 'Upload timed out. The server may already have received the story; check before retrying.')
            : (loading ? 'Could not load the story. Check the URL, network and server CORS configuration.'
                : 'Could not confirm upload. Check the URL, network and server CORS configuration. The server may already have received the story.');
        transferStatus.textContent = message;
        logActivity('❌ Story transfer: ' + message);
    } finally {
        clearTimeout(timeout);
        transferInProgress = false;
        for (const control of controls) {
            control.disabled = false;
        }
    }
});

function isServerStoryExport(payload) {
    return payload?.version === 1 && isStoryState(payload.storyState);
}

function readSavedStories() {
    try {
        const parsed = JSON.parse(localStorage.getItem(SAVED_STORIES_STORAGE) || '{}');
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (error) {
        logError('Could not read saved stories', error);
        return {};
    }
}

function renderSavedStories() {
    if (!storyStorageList) return;
    storyStorageList.replaceChildren();
    const entries = Object.entries(readSavedStories())
        .filter(([, entry]) => entry && entry.storyState)
        .sort(([, a], [, b]) => String(b.savedAt || '').localeCompare(String(a.savedAt || '')));
    const selectedName = localStorage.getItem(SAVED_STORY_SELECTION_STORAGE) || '';

    const newRow = document.createElement('label');
    newRow.className = 'story-storage-entry';
    const newRadio = document.createElement('input');
    newRadio.type = 'radio';
    newRadio.name = 'story-storage-selection';
    newRadio.value = '';
    newRadio.checked = !selectedName;
    const newDetails = document.createElement('span');
    newDetails.className = 'story-storage-details';
    const newTitle = document.createElement('strong');
    newTitle.textContent = 'New story';
    newDetails.appendChild(newTitle);
    newRow.append(newRadio, newDetails);
    storyStorageList.appendChild(newRow);

    for (const [name, entry] of entries) {
        const row = document.createElement('label');
        row.className = 'story-storage-entry';

        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = 'story-storage-selection';
        radio.value = name;
        radio.checked = name === selectedName;

        const details = document.createElement('span');
        details.className = 'story-storage-details';
        const title = document.createElement('strong');
        title.textContent = name;
        details.appendChild(title);
        if (entry.savedAt) {
            const timestamp = document.createElement('small');
            timestamp.className = 'text-muted';
            const date = new Date(entry.savedAt);
            timestamp.textContent = Number.isNaN(date.getTime()) ? '' : date.toLocaleString();
            details.appendChild(timestamp);
        }

        row.append(radio, details);
        storyStorageList.appendChild(row);
    }
}
function openStoryStorageDialog() {
    if (!storyStorageDialog) return;
    renderSavedStories();
    if (storyStorageNameInput) {
        storyStorageNameInput.value = storyTitle || '';
        storyStorageNameInput.placeholder = 'Story name';
    }
    storyStorageDialog.showModal();
    storyStorageNameInput?.focus();
    storyStorageNameInput?.select();
}

function selectedSavedStoryName() {
    return storyStorageList?.querySelector('input[name="story-storage-selection"]:checked')?.value || '';
}

function deleteSelectedStory() {
    const name = selectedSavedStoryName();
    if (!name) {
        alert('Select a saved story to delete.');
        return;
    }
    if (!confirm('Delete the saved story "' + name + '"?')) return;

    const stories = readSavedStories();
    if (!stories[name]) return;
    delete stories[name];
    try {
        localStorage.setItem(SAVED_STORIES_STORAGE, JSON.stringify(stories));
        localStorage.removeItem(SAVED_STORY_SELECTION_STORAGE);
        logActivity('🗑️ Saved story "' + name + '" deleted');
        renderSavedStories();
        if (storyStorageNameInput) storyStorageNameInput.value = storyTitle || '';
    } catch (error) {
        logError('Could not delete saved story "' + name + '"', error);
        alert('The saved story could not be deleted. Check the Activity Log for details.');
    }
}

function loadSelectedStory() {
    const name = selectedSavedStoryName();
    if (!name) {
        if (confirm('Start a new story? This clears the current story view but keeps saved stories.')) {
            localStorage.removeItem(SAVED_STORY_SELECTION_STORAGE);
            resetStory();
            storyStorageDialog?.close();
        }
        return;
    }
    loadSavedStory(name);
}

function saveNamedStory() {
    if (!storyStorageNameInput) return;
    const name = storyStorageNameInput.value.trim();
    if (!name) {
        alert('Please enter a name for this story.');
        storyStorageNameInput.focus();
        return;
    }

    const stories = readSavedStories();
    if (stories[name] && !confirm('Overwrite the saved story "' + name + '"?')) return;

    stories[name] = {
        ...buildStoryExportPayload(),
        savedName: name,
        savedAt: new Date().toISOString()
    };
    try {
        localStorage.setItem(SAVED_STORIES_STORAGE, JSON.stringify(stories));
        localStorage.setItem(SAVED_STORY_SELECTION_STORAGE, name);
        logActivity('💾 Story "' + name + '" saved to local storage');
        renderSavedStories();
    } catch (error) {
        logError('Could not save story "' + name + '"', error);
        alert('The story could not be saved. Local storage may be full or unavailable.');
    }
}

function loadSavedStory(name) {
    const entry = readSavedStories()[name];
    if (!entry?.storyState) return;
    if (!confirm('Load the saved story "' + name + '"? This replaces the current story view.')) return;
    try {
        localStorage.setItem(SAVED_STORY_SELECTION_STORAGE, name);
        applyImportedStoryData(entry);
        storyStorageDialog?.close();
        logActivity('📂 Saved story "' + name + '" loaded');
    } catch (error) {
        logError('Could not load saved story "' + name + '"', error);
        alert('The saved story could not be loaded. Check the Activity Log for details.');
    }
}

if (storyStorageSaveBtn) {
    storyStorageSaveBtn.addEventListener('click', saveNamedStory);
}
if (storyStorageLoadBtn) {
    storyStorageLoadBtn.addEventListener('click', loadSelectedStory);
}
if (storyStorageDeleteBtn) {
    storyStorageDeleteBtn.addEventListener('click', deleteSelectedStory);
}

function askImportJson() {
    const dialog = document.getElementById('import-dialog');
    const area = document.getElementById('import-dialog-text');
    if (!dialog || !area) return Promise.resolve(prompt('Paste the JSON that was created by "Export Story Data":'));
    area.value = '';
    dialog.showModal();
    area.focus();
    return new Promise(resolve => {
        dialog.addEventListener('close', () => {
            resolve(dialog.returnValue === 'ok' ? area.value : null);
        }, {once: true});
    });
}

if (importStoryBtn) {
    importStoryBtn.addEventListener('click', async () => {
        logActivity('📥 Import Story Data button pressed');
        const raw = await askImportJson();
        if (!raw) {
            logActivity('ℹ️ Import cancelled: No data provided');
            return;
        }
        let parsed;
        try {
            parsed = JSON.parse(raw);
        } catch (err) {
            logError('Import failed: Invalid JSON input', err);
            alert('The provided text is not valid JSON. Please try again.');
            return;
        }

        try {
            applyImportedStoryData(parsed);
            logActivity('✅ Story data imported');
        } catch (err) {
            logError('Failed to apply imported story data', err);
            alert('The story data could not be imported. Check the log for details.');
        }
    });
}

if (downloadChapterBtn) {
    downloadChapterBtn.addEventListener('click', () => {
        if (!downloadableChapterUrl) return;
        const link = document.createElement('a');
        link.href = downloadableChapterUrl;
        link.download = downloadableChapterFilename || 'chapter.wav';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        logActivity('⬇️ Chapter audio download initiated');
    });
}

function buildStoryExportPayload() {
    const settingsSnapshot = {
        autoplay: autoplayCheckbox ? autoplayCheckbox.checked : undefined,
        language: languageSelect ? languageSelect.value : undefined,
        outlineSystemPrompt: outlineSystemPromptInput ? outlineSystemPromptInput.value : undefined,
        chapterSystemPrompt: chapterSystemPromptInput ? chapterSystemPromptInput.value : undefined,
        storyPrompt: storyPromptInput ? storyPromptInput.value : undefined,
        outlineModel: outlineModelSelect ? outlineModelSelect.value : undefined,
        chapterModel: chapterModelSelect ? chapterModelSelect.value : undefined,
        openaiVoice: openAIVoicePreference,
        browserVoice: browserVoicePreference,
        openaiInstructions: getCurrentVoiceInstructions(),
        openaiTTSModel: openaiTTSModelSelect ? openaiTTSModelSelect.value : undefined
    };

    return {
        version: 1,
        exportedAt: new Date().toISOString(),
        settings: settingsSnapshot,
        storyState: {
            outline: outline,
            storyTitle,
            storySubtitle,
            storyDescription,
            storyDetails,
            ...bookConcept,
            storyCharacters,
            selectedIndex
        },
        readingPosition: loadReadingPosition()
    };
}

function applyImportedStoryData(payload, {prefetch = true, reportMissingSettings = true} = {}) {
    if (!payload || typeof payload !== 'object') {
        throw new Error('Import payload must be an object');
    }

    const missingSettings = applyImportedSettings(payload.settings);

    const importedStory = payload.storyState;
    if (isStoryState(importedStory)) {
        const linkedIndex = outline.length ? null : chapterIndexFromAnchor();
        invalidateStoryPlayback();
        resetChapterAudioDownload();
        restoreStoryFields(importedStory, {normalizeText: true});

        renderOutline();
        const initialIndex = outline[linkedIndex] ? linkedIndex : selectedIndex;
        if (initialIndex !== null) {
            selectOutlineIndex(initialIndex, prefetch, 'replace');
        } else if (outline.length > 0) {
            updateChapterAnchor(null, 'replace');
            showMessageInChapterContainer('<div class="placeholder">Story imported. Select a chapter to view or generate.</div>');
        } else {
            // Keep a pending deep link only when there was no previous outline.
            if (linkedIndex === null) updateChapterAnchor(null, 'replace');
            showMessageInChapterContainer('<div class="placeholder">Story imported but no outline entries found.</div>');
        }
        saveStoryState();
    } else {
        logActivity('⚠️ Imported data had no readable story fields; keeping current story state');
    }

    const readingPosition = payload.readingPosition;
    if (Number.isInteger(readingPosition?.chapter) && readingPosition.chapter >= 0 && outline[readingPosition.chapter]) {
        const char = Number.isInteger(readingPosition.char) && readingPosition.char >= 0 ? readingPosition.char : 0;
        saveReadingPosition(readingPosition.chapter, char);
    } else if (readingPosition === null) {
        clearReadingPosition();
    }

    updatePlayButtonState();

    if (reportMissingSettings && missingSettings && missingSettings.length) {
        logActivity(`⚠️ Missing settings in import data: ${missingSettings.join(', ')}`);
    }
}

function applyImportedSettings(settings) {
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
        logActivity('⚠️ Imported data missing settings; keeping current configuration');
        return [];
    }

    const expectedKeys = [
        'language',
        'outlineSystemPrompt',
        'chapterSystemPrompt',
        'storyPrompt',
        'outlineModel',
        'chapterModel',
        'openaiVoice',
        'openaiInstructions',
        'openaiTTSModel'
    ];
    const importedSettings = {};
    for (const key of [...expectedKeys, 'browserVoice']) {
        if (typeof settings[key] === 'string' || settings[key] === null) importedSettings[key] = settings[key];
    }
    if (typeof settings.autoplay === 'boolean') importedSettings.autoplay = settings.autoplay;
    // Older exports have a single model for both steps.
    if (typeof settings.model === 'string') {
        if (!('outlineModel' in importedSettings)) importedSettings.outlineModel = settings.model;
        if (!('chapterModel' in importedSettings)) importedSettings.chapterModel = settings.model;
    }
    const missing = ['autoplay', ...expectedKeys].filter(key => !(key in importedSettings));

    if ('autoplay' in importedSettings && autoplayCheckbox) {
        autoplayCheckbox.checked = !!importedSettings.autoplay;
    }
    if ('language' in importedSettings && languageSelect) {
        applySelectValueWithWarning(languageSelect, importedSettings.language, 'language');
    }
    if ('outlineSystemPrompt' in importedSettings && outlineSystemPromptInput) {
        outlineSystemPromptInput.value = importedSettings.outlineSystemPrompt || '';
    }
    if ('chapterSystemPrompt' in importedSettings && chapterSystemPromptInput) {
        chapterSystemPromptInput.value = importedSettings.chapterSystemPrompt || '';
    }
    if ('storyPrompt' in importedSettings && storyPromptInput) {
        storyPromptInput.value = importedSettings.storyPrompt || '';
        try {
            localStorage.setItem(STORY_PROMPT_STORAGE, storyPromptInput.value || '');
        } catch (e) {
        }
    }
    if ('outlineModel' in importedSettings && outlineModelSelect) {
        applySelectValueWithWarning(outlineModelSelect, importedSettings.outlineModel, 'outline model');
        try {
            localStorage.setItem(OUTLINE_MODEL_STORAGE, outlineModelSelect.value || '');
        } catch (e) {
        }
    }
    if ('chapterModel' in importedSettings && chapterModelSelect) {
        applySelectValueWithWarning(chapterModelSelect, importedSettings.chapterModel, 'chapter model');
        try {
            localStorage.setItem(MODEL_STORAGE, chapterModelSelect.value || '');
        } catch (e) {
        }
    }
    if ('openaiVoice' in importedSettings) {
        openAIVoicePreference = openAIVoiceOptions.some(option => option.value === importedSettings.openaiVoice)
            ? importedSettings.openaiVoice : DEFAULT_REALTIME_VOICE;
        try {
            localStorage.setItem(OPENAI_VOICE_STORAGE, openAIVoicePreference);
        } catch (e) { /* storage unavailable */ }
    }
    // Older exports have no browserVoice. Device-local voices may not exist on
    // the importing device; keep the preference and choose an available fallback.
    if (typeof importedSettings.browserVoice === 'string') {
        browserVoicePreference = importedSettings.browserVoice;
        try {
            localStorage.setItem(BROWSER_VOICE_STORAGE, browserVoicePreference);
        } catch (e) { /* storage unavailable */ }
    }
    if ('openaiInstructions' in importedSettings) {
        if (openaiInstructionsTextarea) {
            openaiInstructionsTextarea.value = importedSettings.openaiInstructions || '';
        }
        if (openaiInstructionsSelect) {
            applySelectValueWithWarning(openaiInstructionsSelect, importedSettings.openaiInstructions, 'voice instructions');
        }
        try {
            localStorage.setItem(OPENAI_INSTRUCTIONS_STORAGE, importedSettings.openaiInstructions || '');
        } catch (e) {
        }
    }
    if ('openaiTTSModel' in importedSettings && openaiTTSModelSelect) {
        const model = normalizePlaybackModel(importedSettings.openaiTTSModel);
        if (activePlayback && activePlayback.ttsModel !== model) stopPlayback();
        openaiTTSModelSelect.value = model;
        try {
            localStorage.setItem(OPENAI_TTS_MODEL_STORAGE, openaiTTSModelSelect.value || '');
        } catch (e) {
        }
    }

    saveSettings();
    updatePlaybackVoiceUI();

    return missing;
}

function applySelectValueWithWarning(selectEl, value, label) {
    if (!selectEl) return;
    const targetValue = value === undefined || value === null ? '' : value;
    const exists = Array.from(selectEl.options).some(opt => opt.value === targetValue);
    if (!exists) {
        logActivity(`⚠️ Imported ${label} "${targetValue}" is not available; keeping current selection`);
        return;
    }
    selectEl.value = targetValue;
}

// Cancel first, then install a new session synchronously, before any async work.
function startPlayback(chapterIdx = null, startChar = 0, {paused = false} = {}) {
    if (activePlayback && activePlayback.chapterIdx !== chapterIdx && chapterIdx !== null) {
        logActivity(`⏭️ Switching playback to chapter ${chapterIdx + 1}`);
    }
    stopPlayback(true);
    queuedPrefetch = null;
    const session = new PlaybackSession(chapterIdx);
    session.positionChar = startChar;
    if (paused) {
        session.paused = true;
        session.resumePromise = new Promise(resolve => { session.resume = resolve; });
    }
    activePlayback = session;
    if (session.browserVoiceMode) {
        startBrowserVoiceMedia(session);
    } else {
        // Unlock the same HTML audio element in the initiating user gesture.
        // The tiny silent sample ends on its own; actual speech replaces it
        // after synthesis. No silent loop or separate background audio.
        const audio = document.createElement('audio');
        audio.hidden = true;
        audio.preload = 'auto';
        document.body.appendChild(audio);
        session.realtimeAudio = audio;
        session.audioUnlockURL = URL.createObjectURL(window.RealtimeSpeech.wavBlob([new Uint8Array(2400)]));
        audio.src = session.audioUnlockURL;
        // A platform without custom Media Session handlers may try to replay
        // the ended source during a synthesis gap. Resume the session instead.
        audio.addEventListener('play', () => {
            if (session.isCurrent() && !session.audioUnlockURL && !session.realtimePlayer) {
                audio.pause();
                if (session.paused) setPlaybackPaused(false);
            }
        });
        try {
            Promise.resolve(audio.play()).catch(error => {
                if (session.isCurrent() && session.audioUnlockURL && error.name !== 'AbortError') {
                    logActivity('⚠️ Audio initialization: ' + error.message);
                }
            });
        } catch (error) {
            logActivity('⚠️ Audio initialization: ' + error.message);
        }
    }
    if (chapterIdx !== null && outline[chapterIdx]) {
        selectOutlineIndex(chapterIdx, false);
        saveReadingPosition(chapterIdx, startChar);
    }
    updatePlayButtonState();
    requestWakeLock();
    runPlayback(session, startChar);
}

function stopPlayback(keepWakeLock = false) {
    const session = activePlayback;
    if (session) {
        saveCurrentPlaybackPosition(session);
        activePlayback = null;
        // Abort the socket and stop only this session's scheduled audio.
        session.controller.abort();
        session.realtimePlayer?.close();
        if (session.browserMediaAudio) {
            session.browserMediaAudio.pause();
            session.browserMediaAudio.removeAttribute('src');
            session.browserMediaAudio.load();
            session.browserMediaAudio.remove();
        }
        if (session.browserMediaURL) URL.revokeObjectURL(session.browserMediaURL);
        if (session.realtimeAudio) {
            session.realtimeAudio.pause();
            session.realtimeAudio.removeAttribute('src');
            session.realtimeAudio.load();
            session.realtimeAudio.remove();
        }
        if (session.audioUnlockURL) URL.revokeObjectURL(session.audioUnlockURL);
        if (session.lastAudioURL) URL.revokeObjectURL(session.lastAudioURL);
        session.resume?.();
        clearTTSHighlights();
    }
    if (!keepWakeLock) releaseWakeLock();
    updatePlayButtonState();
}

function invalidateStoryPlayback() {
    stopPlayback();
    storyRevision++;
    queuedPrefetch = null;
    currentParagraphs = [];
    currentParagraphChapterIdx = null;
    currentHighlightedParagraphIndex = null;
    resetStoryChat();

    // Release the generation slot immediately. Old requests may still settle,
    // but their revision/identity checks prevent writes to the next story.
    const controller = generationController;
    generationController = null;
    controller?.abort();
    generationRevision = null;
    outlineGenerationPromise = null;
    chapterGenerationPromise = null;
    generatingChapterIndex = null;
    isGenerating = false;
    generateOutlineBtn.disabled = false;
    setWholeStoryGenerationState(false);
    updatePlayButtonState();
}

function togglePlaybackPause() {
    if (activePlayback) setPlaybackPaused(!activePlayback.paused);
}

function setPlaybackPaused(paused) {
    const session = activePlayback;
    if (!session || session.paused === paused) return;
    session.paused = paused;
    if (paused) {
        session.resumePromise = new Promise(resolve => { session.resume = resolve; });
        saveCurrentPlaybackPosition(session);
        setRealtimeAudioPaused(session, true);
        setBrowserVoiceMediaPaused(session, true);
        if (session.utterance) window.speechSynthesis.pause();
        logActivity('⏸️ Playback paused');
    } else {
        session.resume?.();
        session.resume = null;
        session.resumePromise = null;
        // If still buffering, the playback loop will start audio when ready.
        setRealtimeAudioPaused(session, false);
        setBrowserVoiceMediaPaused(session, false);
        if (session.utterance) window.speechSynthesis.resume();
        logActivity('▶️ Playback resumed');
    }
    updatePlayButtonState();
}

// SpeechSynthesis has no HTML media element of its own. A local, genuinely
// silent audio track provides a best-effort Media Session target for headsets.
// It exists only for this playback session; never keep it playing after Stop.
function startBrowserVoiceMedia(session) {
    try {
        const audio = document.createElement('audio');
        audio.hidden = true;
        audio.loop = true;
        audio.preload = 'auto';
        // Ten seconds of 24kHz 16-bit mono zero samples, no network request.
        // Do not mute the element: some browsers ignore muted media controls.
        session.browserMediaURL = URL.createObjectURL(window.RealtimeSpeech.wavBlob([new Uint8Array(24000 * 2 * 10)]));
        audio.src = session.browserMediaURL;
        session.browserMediaAudio = audio;
        document.body.appendChild(audio);
        // Fallback when the OS changes the element directly rather than
        // delivering an explicit MediaSession action. State checks avoid loops.
        audio.addEventListener('pause', () => {
            if (session.isCurrent() && !session.paused && audio.paused && !audio.error) {
                logActivity('🎧 Browser voice media paused');
                setPlaybackPaused(true);
            }
        });
        audio.addEventListener('play', () => {
            if (session.isCurrent() && session.paused && !audio.paused && !session.browserMediaPriming) {
                logActivity('🎧 Browser voice media resumed');
                setPlaybackPaused(false);
            }
        });
        audio.addEventListener('error', () => {
            if (session.isCurrent() && audio.error) logActivity('⚠️ Browser voice media controls unavailable: ' + audio.error.code);
        });
        if (session.paused) {
            // A paragraph jump can create a new paused session. Unlock its
            // carrier in this user gesture, then leave it paused for Resume.
            session.browserMediaPriming = true;
            const finish = () => {
                session.browserMediaPriming = false;
                if (session.isCurrent() && session.paused) audio.pause();
            };
            try {
                Promise.resolve(audio.play()).then(finish, error => {
                    finish();
                    if (session.isCurrent() && error.name !== 'AbortError') logActivity('⚠️ Browser voice media controls unavailable: ' + error.message);
                });
            } catch (error) {
                finish();
                logActivity('⚠️ Browser voice media controls unavailable: ' + error.message);
            }
        } else setBrowserVoiceMediaPaused(session, false);
    } catch (error) {
        logActivity('⚠️ Browser voice media controls unavailable: ' + error.message);
    }
}

function setBrowserVoiceMediaPaused(session, paused) {
    const audio = session.browserMediaAudio;
    if (!audio) return;
    const command = ++session.browserMediaCommand;
    if (paused) {
        audio.pause();
        return;
    }
    const fail = error => {
        if (session.isCurrent() && command === session.browserMediaCommand) {
            logActivity('⚠️ Browser voice media controls unavailable: ' + (error?.message || String(error)));
        }
        // The helper is optional: never interrupt SpeechSynthesis on failure.
    };
    try { Promise.resolve(audio.play()).catch(fail); }
    catch (error) { fail(error); }
}

function setRealtimeAudioPaused(session, paused) {
    session.realtimePlayer?.setPaused(paused);
}

function currentPlaybackChar(session) {
    if (session.utterance) return session.speechPosition;
    const player = session.realtimePlayer;
    const chunk = session.realtimeChunk;
    if (!player || !chunk) return null;
    return Math.min(chunk.end - 1, chunk.start + Math.floor((chunk.end - chunk.start) * player.progress()));
}

// Navigate by the same paragraph boundaries used for the yellow highlight.
function getMarkedPlaybackPosition(session) {
    if (!session || !outline[session.chapterIdx]) return null;
    const chapter = session.chapterIdx;
    const paragraphs = splitTextIntoParagraphs(outline[chapter].chapterText);
    const index = currentParagraphChapterIdx === chapter && paragraphs[currentHighlightedParagraphIndex]
        ? currentHighlightedParagraphIndex : findParagraphIndexByChar(paragraphs, session.positionChar);
    return {chapter, char: paragraphs[index]?.start ?? 0, paragraphs, index};
}

function getParagraphNavigationTarget(direction) {
    const position = getMarkedPlaybackPosition(activePlayback);
    if (!position || position.index < 0) return null;
    const {chapter, paragraphs, index} = position;
    const adjacent = paragraphs[index + direction];
    if (adjacent) return {chapter, char: adjacent.start};
    if (direction > 0 && outline[chapter + 1]) return {chapter: chapter + 1, char: 0};
    if (direction < 0 && outline[chapter - 1]?.chapterText) {
        const previous = splitTextIntoParagraphs(outline[chapter - 1].chapterText);
        if (previous.length) return {chapter: chapter - 1, char: previous[previous.length - 1].start};
    }
    return null;
}

function updateParagraphNavigationState() {
    previousParagraphBtn.disabled = !getParagraphNavigationTarget(-1);
    nextParagraphBtn.disabled = !getParagraphNavigationTarget(1);
}

function navigatePlaybackParagraph(direction) {
    const target = getParagraphNavigationTarget(direction);
    if (!target) return;
    const paused = activePlayback.paused;
    logActivity(`⏭️ ${direction < 0 ? 'Previous' : 'Next'} paragraph in chapter ${target.chapter + 1}`);
    // Cancel existing audio and pending synthesis before starting from the new
    // paragraph. Preserve pause so Resume starts exactly at the chosen point.
    startPlayback(target.chapter, target.char, {paused});
}

function saveCurrentPlaybackPosition(session) {
    const char = currentPlaybackChar(session);
    if (session.isCurrent() && char !== null) saveReadingPosition(session.chapterIdx, char);
}

function startBackgroundGenerationAfter(idx) {
    // Background work must never prompt for an API key or try to generate offline.
    if (navigator.onLine === false || !getApiKey()) return;
    const nextIdx = idx + 1;
    if (!outline[idx]?.chapterText || !outline[nextIdx] || outline[nextIdx].chapterText) return;
    if (activePlayback && activePlayback.chapterIdx !== idx) return;
    if (isGeneratingWholeStory) return;
    if (isGenerating) {
        queuedPrefetch = {idx: nextIdx, revision: storyRevision};
        return;
    }
    logActivity(`🔄 Starting background generation for chapter ${nextIdx + 1}`);
    generateChapter(nextIdx, false).catch(err => {
        logError(`Background generation of chapter ${nextIdx + 1} failed`, err);
    });
}

function runQueuedPrefetch() {
    const queued = queuedPrefetch;
    queuedPrefetch = null;
    if (!queued) return;
    // Allow a foreground playback request to acquire the generation slot first.
    setTimeout(() => {
        const {idx, revision} = queued;
        if (revision !== storyRevision) return;
        const currentIdx = activePlayback ? activePlayback.chapterIdx : selectedIndex;
        if (currentIdx !== idx - 1) return;
        startBackgroundGenerationAfter(idx - 1);
    }, 0);
}

// Chapter text generation is shared and may remain useful after switching chapters.
// Do not abort it with a playback session; stop waiting and reuse its result later.
async function ensurePlaybackOutline(session) {
    while (!outline.length) {
        session.check();
        if (navigator.onLine === false) {
            throw new PlaybackUnavailableError('No story is saved. Connect to the internet to generate or import a story.');
        }
        if (isGenerating) {
            const pending = chapterGenerationPromise || outlineGenerationPromise;
            const requestedOutline = generationRevision === storyRevision && !!outlineGenerationPromise;
            await session.wait(pending.catch(err => {
                if (requestedOutline) throw err;
            }));
            session.check();
            if (requestedOutline && !outline.length) return false;
        } else {
            await session.wait(generateOutline(true, true));
            session.check();
            if (!outline.length) return false;
        }
    }
    return true;
}

async function ensurePlaybackChapter(session, idx) {
    while (outline[idx] && !outline[idx].chapterText) {
        session.check();
        if (navigator.onLine === false) {
            throw new PlaybackUnavailableError('This chapter has not been generated. Reconnect to generate its text.');
        }
        if (isGenerating) {
            const requestedChapter = generationRevision === storyRevision && generatingChapterIndex === idx;
            const pending = chapterGenerationPromise || outlineGenerationPromise;
            await session.wait(pending.catch(err => {
                if (requestedChapter) throw err;
            }));
            session.check();
            if (requestedChapter && !outline[idx]?.chapterText) return false;
        } else {
            await session.wait(generateChapter(idx, true, {forPlayback: true}));
            session.check();
            if (!outline[idx]?.chapterText) return false;
        }
    }
    return !!outline[idx]?.chapterText;
}

// Retry the failed operation, not the entire chapter. The session owns the
// timer, and cancellation or a pause prevents the next attempt from starting.
async function retryPlaybackOperation(session, description, operation) {
    for (let attempt = 0; ; attempt++) {
        await session.waitUntilResumed();
        try {
            const result = await operation(attempt);
            session.check();
            return result;
        } catch (error) {
            session.check();
            if (error instanceof PlaybackUnavailableError || attempt >= PLAYBACK_RETRY_DELAYS_MS.length) {
                throw error;
            }

            const delay = PLAYBACK_RETRY_DELAYS_MS[attempt];
            session.phase = 'buffering';
            updatePlayButtonState();
            logActivity(`⚠️ ${description} failed. Retry ${attempt + 1}/${PLAYBACK_RETRY_DELAYS_MS.length} in ${delay / 1000}s: ${error?.message || String(error)}`);
            await session.delay(delay);
        }
    }
}

async function runPlayback(session, startChar) {
    try {
        if (!await retryPlaybackOperation(session, 'Outline generation', () => ensurePlaybackOutline(session))) return;
        session.check();
        if (!Number.isInteger(session.chapterIdx) || !outline[session.chapterIdx]) {
            if (session.chapterIdx !== null) {
                session.chapterIdx = 0;
                startChar = 0;
            } else {
                session.chapterIdx = selectedIndex !== null && outline[selectedIndex]
                    ? selectedIndex : Math.max(0, outline.findIndex(item => item.chapterText));
            }
        }

        // Iteration, rather than recursively chaining playback through onended,
        // ensures each chapter is finished (including its download) before advancing.
        while (outline[session.chapterIdx]) {
            session.check();
            const idx = session.chapterIdx;
            session.positionChar = startChar;
            selectOutlineIndex(idx, false);
            saveReadingPosition(idx, startChar);
            session.phase = 'buffering';
            updatePlayButtonState();

            await session.waitUntilResumed();
            if (!await retryPlaybackOperation(session, `Chapter ${idx + 1} generation`,
                () => ensurePlaybackChapter(session, idx))) return;
            session.check();

            await session.waitUntilResumed();
            selectOutlineIndex(idx, false);
            startBackgroundGenerationAfter(idx);
            if (session.browserVoiceMode) await speakChapterWithBrowserVoice(session, idx, startChar);
            else await speakChapterWithOpenAI(session, idx, startChar);
            session.check();
            clearTTSHighlights();
            logActivity(`✅ Finished speaking chapter ${idx + 1}: "${outline[idx].title}"`);

            if (!outline[idx + 1]) {
                logActivity('🎉 All chapters completed!');
                break;
            }
            saveReadingPosition(idx + 1, 0);
            if (autoplayCheckbox && !autoplayCheckbox.checked) {
                logActivity('⏸️ Autoplay disabled');
                break;
            }
            session.chapterIdx = idx + 1;
            startChar = 0;
        }
    } catch (err) {
        if (session.isCurrent()) {
            const context = Number.isInteger(session.chapterIdx) ? ` for chapter ${session.chapterIdx + 1}` : '';
            logError('Playback failed' + context, err);
            // Keep the readable chapter (and its selection) on screen. If
            // automatic generation failed, restore the normal empty placeholder
            // instead of leaving a spinner or replacing text with an error.
            if (outline[session.chapterIdx] && !outline[session.chapterIdx].chapterText) {
                selectOutlineIndex(session.chapterIdx, false);
            } else if (!outline.length) {
                showMessageInChapterContainer('<div class="placeholder">No outline yet. Generate one to start.</div>');
            }
            const logTitle = activityLog?.closest('.card')?.querySelector('.section-titlebar');
            setSectionCollapsed(logTitle, false);
            scrollToSection(logTitle || activityLog);
        }
    } finally {
        // An older session must never clean up the new one.
        if (session.isCurrent()) stopPlayback();
    }
}

// Browser engines may stop unexpectedly on very long utterances. Use small
// paragraph-preserving chunks and keep character offsets in the original text.
function buildBrowserSpeechChunks(paragraphs, startChar, text) {
    const chunks = [];
    const maxLength = 400;
    for (const paragraph of paragraphs) {
        if (paragraph.end <= startChar) continue;
        let start = Math.max(paragraph.start, startChar);
        while (start < paragraph.end) {
            while (start < paragraph.end && /\s/.test(text[start])) start++;
            if (start >= paragraph.end) break;
            let end = Math.min(start + maxLength, paragraph.end);
            if (end < paragraph.end) {
                // Prefer a whitespace boundary; hard-split unusually long words.
                const space = text.slice(start, end).search(/\s\S*$/);
                if (space > 0) end = start + space;
            }
            chunks.push({start, end, text: text.slice(start, end)});
            start = end;
        }
    }
    return chunks;
}

async function speakChapterWithBrowserVoice(session, idx, startChar = 0) {
    session.check();
    const synth = window.speechSynthesis;
    if (!synth || !window.SpeechSynthesisUtterance) {
        throw new Error('Browser speech synthesis is not available on this device.');
    }
    const voice = availableBrowserVoices().find(v => browserVoiceId(v) === openaiVoiceSelect.value);
    if (!voice) throw new Error('Select an available browser voice.');
    if (navigator.onLine === false && !voiceAvailableOffline(voice)) {
        throw new Error('This browser voice needs internet. Select a local voice.');
    }
    const text = outline[idx].chapterText;
    const paragraphs = splitTextIntoParagraphs(text);
    const normalizedStart = normalizeStartCharToParagraph(paragraphs,
        startChar > 0 && startChar < text.length ? startChar : 0);
    const chunks = buildBrowserSpeechChunks(paragraphs, normalizedStart, text);
    if (!chunks.length) throw new Error('No readable chapter text');

    logActivity(`🔊 Speaking chapter ${idx + 1} using browser voice "${voice.name}"`);
    for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        await retryPlaybackOperation(session, `Browser speech chunk ${i + 1}/${chunks.length} of chapter ${idx + 1}`, async () => {
            if (navigator.onLine === false && !voiceAvailableOffline(voice)) {
                throw new Error('This browser voice needs internet. Select a local voice.');
            }
            saveReadingPosition(idx, chunk.start);
            await speakBrowserChunk(session, synth, voice, chunk);
        });
    }
}

async function speakBrowserChunk(session, synth, voice, chunk) {
    session.check();
    const utterance = new SpeechSynthesisUtterance(chunk.text);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    session.utterance = utterance; // Retain a strong reference until completion.
    session.speechPosition = chunk.start;
    session.phase = 'playing';
    updatePlayButtonState();
    highlightPlaybackPosition(session, chunk.start);

    try {
        await new Promise((resolve, reject) => {
            let settled = false;
            let watchdog;
            const finish = error => {
                if (settled) return;
                settled = true;
                clearInterval(watchdog);
                session.signal.removeEventListener('abort', abort);
                utterance.onend = utterance.onerror = utterance.onboundary = null;
                if (error) reject(error);
                else resolve();
            };
            const abort = () => {
                // Settle and detach before cancel(), which can itself fire events.
                finish(new DOMException('Playback cancelled', 'AbortError'));
                synth.cancel();
                if (synth.paused) synth.resume();
            };
            session.signal.addEventListener('abort', abort, {once: true});
            let lastSaveTime = Date.now();
            // The browser engine can fail to emit onend (or get stuck speaking).
            // Count only non-paused time and stop rather than repeat a stuck utterance.
            const maxActiveMs = Math.max(20, 15 + Array.from(chunk.text).length * 0.5) * 1000;
            let activeMs = 0;
            let lastTick = performance.now();
            watchdog = setInterval(() => {
                const now = performance.now();
                if (!session.paused) activeMs += now - lastTick;
                lastTick = now;
                if (activeMs > maxActiveMs) finish(new PlaybackUnavailableError('Browser speech exceeded the utterance duration limit'));
            }, 1000);
            utterance.onboundary = event => {
                if (!session.isCurrent() || session.utterance !== utterance) return;
                if (!Number.isFinite(event.charIndex)) return;
                const char = Math.min(chunk.end - 1, chunk.start + Math.max(0, event.charIndex));
                session.speechPosition = char;
                highlightPlaybackPosition(session, char);
                if (Date.now() - lastSaveTime > 10000) {
                    saveReadingPosition(session.chapterIdx, char);
                    lastSaveTime = Date.now();
                }
            };
            utterance.onend = () => finish();
            utterance.onerror = event => finish(new Error('Browser speech failed: ' + (event.error || 'unknown error')));
            try {
                if (synth.paused && !session.paused) synth.resume();
                synth.speak(utterance);
                if (session.paused) synth.pause();
            } catch (error) {
                finish(error);
            }
        });
    } catch (error) {
        saveCurrentPlaybackPosition(session);
        // An errored utterance must not remain in the synthesizer queue when we
        // retry it. Never cancel speech belonging to a newer session.
        if (session.isCurrent() && session.utterance === utterance) synth.cancel();
        throw error;
    } finally {
        // Never cancel the global synthesizer here: another session may already
        // be speaking. Stop/switch explicitly aborts the old utterance instead.
        if (session.utterance === utterance) {
            session.utterance = null;
            session.speechPosition = null;
        }
    }
}


async function speakChapterWithOpenAI(session, idx, startChar = 0) {
    session.check();
    if (navigator.onLine === false) throw new PlaybackUnavailableError('OpenAI Realtime needs internet. Select Browser Voice to read offline.');
    if (!session.realtimeAudio) throw new Error('HTML audio is unavailable');
    const text = outline[idx].chapterText;
    const normalizedStart = normalizeStartCharToParagraph(splitTextIntoParagraphs(text),
        startChar > 0 && startChar < text.length ? startChar : 0);
    saveReadingPosition(idx, normalizedStart);

    let key = getApiKey();
    if (!key) {
        const entered = prompt('OpenAI API key not found. Please enter it:');
        if (entered) setApiKey(entered.trim());
        key = getApiKey();
        if (key) refreshModelLists();
    }
    if (!key) throw new Error('OpenAI API key required for Realtime speech');

    const voice = openaiVoiceSelect.value || DEFAULT_REALTIME_VOICE;
    const instructions = getCurrentVoiceInstructions();
    const chunks = window.RealtimeSpeech.splitText(text, normalizedStart);
    if (!chunks.length) throw new Error('No readable chapter text');

    logActivity(`🔊 Speaking chapter ${idx + 1} using ${session.ttsModel} / ${voice} in ${chunks.length} realtime chunk(s)`);
    await playRealtimeChunks(session, idx, chunks, voice, instructions, key, normalizedStart === 0);
}

// A single connection per chapter with at most one prefetched response.
// The next text chunk can be synthesized while the current audio drains; only
// the current chunk is ever scheduled for playback.
async function playRealtimeChunks(session, chapterIdx, chunks, voice, instructions, key, captureForDownload) {
    let connection = null;
    let transport = new AbortController();
    const abortTransport = () => transport.abort(session.signal.reason);
    session.signal.addEventListener('abort', abortTransport, {once: true});
    if (session.signal.aborted) abortTransport();
    let pending = null;
    const collected = captureForDownload ? [] : null;
    const stats = new window.RealtimeSpeech.NarrationStats('chapter ' + (chapterIdx + 1), chunks.length);
    let outcome = 'interrupted';

    function closeTransport() {
        transport.abort();
        connection?.close();
        connection = null;
    }

    function startPart(chunk) {
        const controller = transport;
        const part = {buffers: []};
        part.outcome = (async () => {
            try {
                session.check();
                if (navigator.onLine === false) throw new PlaybackUnavailableError('OpenAI Realtime needs internet.');
                if (!connection || connection.closed) {
                    const opened = await window.RealtimeSpeech.Connection.open(key, session.ttsModel, voice, instructions, controller.signal);
                    if (controller.signal.aborted) {
                        opened.close();
                        throw controller.signal.reason;
                    }
                    connection = opened;
                }
                session.check();
                if (controller.signal.aborted) throw controller.signal.reason;
                await connection.speak(chunk.text, bytes => {
                    if (!session.isCurrent()) return;
                    part.buffers.push(bytes);
                }, {stats, segment: chunks.indexOf(chunk) + 1});
                return {buffers: part.buffers};
            } catch (error) {
                return {error};
            }
        })();
        return part;
    }
    try {
        for (let i = 0; i < chunks.length; i++) {
            const chunk = chunks[i];
            let nextPending = null;
            await retryPlaybackOperation(session,
                `Realtime speech chunk ${i + 1}/${chunks.length} of chapter ${chapterIdx + 1}`, async attempt => {
                if (attempt > 0) {
                    // Discard any failed response and lookahead before retrying.
                    // Await an in-flight prefetch before reusing its connection slot.
                    closeTransport();
                    await session.wait(Promise.all([pending?.outcome, nextPending?.outcome]));
                    transport = new AbortController();
                    nextPending = null;
                    pending = null;
                }
                session.check();
                session.phase = 'buffering';
                updatePlayButtonState();
                saveReadingPosition(chapterIdx, chunk.start);
                const part = pending || (pending = startPart(chunk));
                let player = null;
                let started = false;
                let timer;
                try {
                    // Validate the synthesized audio before attaching it to the
                    // same media element. Prefetch the next speech while it plays.
                    const result = await session.wait(part.outcome);
                    session.check();
                    if (result.error) throw result.error;
                    await session.waitUntilResumed();
                    if (i + 1 < chunks.length) nextPending = startPart(chunks[i + 1]);
                    player = new window.RealtimeSpeech.MediaElementPlayer(
                        session.realtimeAudio, result.buffers,
                        () => {
                            if (session.isCurrent() && session.realtimePlayer === player && !session.paused) {
                                setPlaybackPaused(true);
                            }
                        },
                        () => {
                            if (session.isCurrent() && session.realtimePlayer === player && session.paused) {
                                setPlaybackPaused(false);
                            }
                        });
                    if (session.lastAudioURL) URL.revokeObjectURL(session.lastAudioURL);
                    session.lastAudioURL = player.url;
                    session.realtimePlayer = player;
                    session.realtimeChunk = chunk;
                    if (session.audioUnlockURL) {
                        URL.revokeObjectURL(session.audioUnlockURL);
                        session.audioUnlockURL = null;
                    }
                    session.phase = 'playing';
                    updatePlayButtonState();
                    highlightPlaybackPosition(session, chunk.start);
                    player.setPaused(session.paused);
                    started = true;
                    let lastSave = Date.now();
                    timer = setInterval(() => {
                        if (!session.isCurrent() || session.paused) return;
                        const char = currentPlaybackChar(session);
                        if (char === null) return;
                        highlightPlaybackPosition(session, char);
                        if (Date.now() - lastSave > 10000) {
                            saveReadingPosition(chapterIdx, char);
                            lastSave = Date.now();
                        }
                    }, 250);

                    let lastClock = player.audio.currentTime;
                    let lastProgress = Date.now();
                    while (!player.finished) {
                        if (session.paused) {
                            await session.waitUntilResumed();
                            lastClock = player.audio.currentTime;
                            lastProgress = Date.now();
                        }
                        await session.wait(Promise.race([player.done, session.delay(250)]));
                        session.check();
                        const clock = player.audio.currentTime;
                        if (session.paused || clock > lastClock) lastProgress = Date.now();
                        else if (Date.now() - lastProgress > 120000) throw new Error('Realtime audio playback stalled');
                        lastClock = clock;
                    }
                    await session.wait(player.done);
                    await session.waitUntilResumed();
                    if (collected) collected.push(...result.buffers);
                } catch (error) {
                    closeTransport();
                    // Do not automatically replay audio already heard after a
                    // local media failure. Continue can restart explicitly.
                    if (started && session.isCurrent()) {
                        throw new PlaybackUnavailableError('Audio playback interrupted: ' + (error?.message || String(error)));
                    }
                    throw error;
                } finally {
                    clearInterval(timer);
                    if (player && !player.audio.ended) saveCurrentPlaybackPosition(session);
                    // Keep the ended source attached between paragraphs so the
                    // platform has a media element even during a synthesis gap.
                    player?.close({keepSource: session.isCurrent()});
                    if (session.realtimePlayer === player) {
                        session.realtimePlayer = null;
                        session.realtimeChunk = null;
                    }
                }
            });
            pending = nextPending;
        }
        session.check();
        if (collected?.length) prepareChapterAudioDownload(chapterIdx, collected);
        outcome = 'completed';
    } finally {
        closeTransport();
        stats.logSummary(outcome);
        session.signal.removeEventListener('abort', abortTransport);
    }
}
