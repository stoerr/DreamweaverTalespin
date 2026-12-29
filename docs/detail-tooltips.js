window.detailTooltips = {
    set(element, text) {
        if (element.dataset.bsTitle === text) return;
        element.dataset.bsTitle = text;
        try {
            const tooltip = globalThis.bootstrap?.Tooltip?.getInstance(element);
            if (tooltip) tooltip.setContent({'.tooltip-inner': text});
            else this.init(element);
        } catch (error) {
            console.warn('Could not update a detail tooltip:', error);
        }
    },

    init(root) {
        const Tooltip = globalThis.bootstrap?.Tooltip;
        if (!Tooltip || !root) return;
        const elements = [...root.querySelectorAll('[data-bs-title]')];
        if (root.matches?.('[data-bs-title]')) elements.unshift(root);
        for (const element of elements) {
            try {
                if (Tooltip.getInstance(element)) continue;
                const extraClass = (element.dataset.bsCustomClass || '').trim().replace(/\s+/g, ' ');
                const tooltip = new Tooltip(element, {
                    container: element.closest('dialog') || document.body,
                    customClass: extraClass ? 'detail-tooltip ' + extraClass : 'detail-tooltip',
                    placement: 'auto',
                    title: () => element.dataset.bsTitle,
                    delay: {show: 1000, hide: 0},
                    html: false
                });
                element.addEventListener('keydown', event => {
                    if (event.key === 'Escape') tooltip.hide();
                });
            } catch (error) {
                console.warn('Could not initialize a detail tooltip:', error);
            }
        }
    },

    dispose(root) {
        const Tooltip = globalThis.bootstrap?.Tooltip;
        if (!Tooltip || !root) return;
        for (const element of root.querySelectorAll('[data-bs-title]')) {
            try {
                Tooltip.getInstance(element)?.dispose();
            } catch (error) {
                console.warn('Could not dispose of a detail tooltip:', error);
            }
        }
    }
};

window.detailTooltips.init(document);
