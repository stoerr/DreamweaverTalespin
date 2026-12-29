// Shared by the browser and the story server.
const BookOutline = (() => {
    const conceptFields = Object.freeze({
        desiredLastingImpact: 'Desired Lasting Impact',
        uniqueSellingProposition: 'Unique Selling Proposition',
        fictionalEnthusiasticReaderReview: 'Fictional Enthusiastic Reader Review',
        fictionalLiteraryAwardJuryStatement: 'Fictional Literary Award Jury Statement',
        emotionalArc: 'Emotional Arc',
        readerExpectations: 'Reader Expectations',
        unforgettableKeyScenes: 'Unforgettable Key Scenes'
    });

    function readConcept(outline) {
        return Object.fromEntries(Object.keys(conceptFields)
            .filter(key => typeof outline?.[key] === 'string' && outline[key].trim())
            .map(key => [key, outline[key]]));
    }

    function conceptDisclosure(outline, escapeText) {
        const entries = Object.entries(readConcept(outline));
        if (!entries.length) return '';
        const fields = entries.map(([key, text]) => '<details><summary>' + conceptFields[key] +
            '</summary><div class="story-details-text">' + escapeText(text) + '</div></details>').join('');
        return '<details class="book-concept"><summary>Book concept</summary>' + fields + '</details>';
    }

    function structuredOutput(name, properties) {
        return {
            type: 'json_schema',
            json_schema: {
                name,
                strict: true,
                schema: {
                    type: 'object',
                    properties,
                    required: Object.keys(properties),
                    additionalProperties: false
                }
            }
        };
    }

    function parseObject(text, label) {
        // A model that needs the server's free-form fallback may wrap JSON in a code fence.
        const source = text.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i, '$1');
        let value;
        try {
            value = JSON.parse(source);
        } catch (error) {
            throw new Error('Could not parse JSON for the ' + label + '.', {cause: error});
        }
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            throw new Error('Expected a JSON object for the ' + label + '.');
        }
        return value;
    }

    async function generate({schema, storyPrompt, systemPrompt, languageInstruction, brainstorming, complete}) {
        const {chapters, ...bookFields} = schema.properties;
        const conceptKeys = Object.keys(conceptFields);
        if (!chapters || !conceptKeys.every(key => Object.hasOwn(bookFields, key))) {
            throw new Error('The outline schema is missing the book concept or chapter plan fields.');
        }
        const commonInstructions = [systemPrompt, languageInstruction].filter(Boolean).join('\n\n');

        const bookResponse = await complete([
            {
                role: 'system',
                content: [commonInstructions, brainstorming,
                    'Current stage: establish the book concept for this story. Return the title, subtitle, all seven concept fields, ' +
                    'the short description, storyDetails, and main character profiles. Keep the reader review and jury statement explicitly fictional. ' +
                    'Leave chapter planning to the next stage.'].filter(Boolean).join('\n\n')
            },
            {role: 'user', content: storyPrompt}
        ], structuredOutput('book_concept', bookFields));
        const book = parseObject(bookResponse, 'book concept');
        if (!Object.keys(bookFields).filter(key => key !== 'characters').every(key => typeof book[key] === 'string') ||
            !conceptKeys.every(key => book[key].trim()) || !Array.isArray(book.characters) || !book.characters.length) {
            throw new Error('The book concept is incomplete.');
        }
        const bookOutline = Object.fromEntries(Object.keys(bookFields).map(key => [key, book[key]]));

        const chapterResponse = await complete([
            {
                role: 'system',
                content: commonInstructions + '\n\nCurrent stage: plan the chapters in reading order using the original story prompt ' +
                    'and the completed book outline. Return only the chapters, each with a title, short description, and detailed account. ' +
                    'Build the established emotional arc and lasting impact through concrete events. Set up and pay off reader expectations, ' +
                    'place the key scenes where they have the strongest effect, and realize the distinctive premise and the qualities described in the fictional review and jury statement. ' +
                    'Work these objectives into what happens in the chapters.'
            },
            {role: 'user', content: 'Original story prompt:\n' + storyPrompt + '\n\nComplete book outline:\n' + JSON.stringify(bookOutline, null, 2)}
        ], structuredOutput('chapter_plan', {chapters}));
        const plan = parseObject(chapterResponse, 'chapter plan');
        if (!Array.isArray(plan.chapters) || !plan.chapters.length ||
            !plan.chapters.every(chapter => Object.keys(chapters.items.properties)
                .every(key => typeof chapter?.[key] === 'string' && chapter[key].trim()))) {
            throw new Error('The chapter plan is incomplete.');
        }
        return {...bookOutline, chapters: plan.chapters};
    }

    function chapterContext(outline, storyPrompt) {
        let context = '';
        if (outline) {
            const {title, subtitle, description, storyDetails, characters} = outline;
            const concept = readConcept(outline);
            const hasConcept = Object.keys(concept).length > 0;
            if (title || subtitle || description || storyDetails || characters || hasConcept) {
                const book = {title, subtitle, ...concept, description, storyDetails, characters};
                context += '\n\nBook context:\n```json\n' + JSON.stringify(book, null, 2) + '\n```';
            }
            if (hasConcept) {
                context += '\n\nRealize the book concept through the events already planned for this chapter. ' +
                    'Use the fictional review and jury statement as creative goals for the story prose.';
            }
        }
        return context + '\n\nThe story prompt is: ' + storyPrompt;
    }

    return {conceptFields, readConcept, conceptDisclosure, generate, chapterContext};
})();

if (typeof module !== 'undefined') module.exports = BookOutline;
else globalThis.BookOutline = BookOutline;
