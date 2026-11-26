/** What every page shares: the saved theme, `lang`, the title template and the viewport. Used by app.vue and error.vue. */
export const useAppShell = () => {
    // Applies the saved theme on every page.
    useThemeMode();

    // `lang` follows the UI locale, so screen readers pick the right voice and CJK text the right glyphs.
    const localeHead = useLocaleHead({ seo: false });

    // Every page sets its own title; the route announcer reads it on navigation.
    useHead(() => ({
        htmlAttrs: localeHead.value.htmlAttrs,
        titleTemplate: (title?: string) => (title ? `${title} · Stationary` : "Stationary"),
        meta: [
            {
                name: "viewport",
                content: "width=device-width, initial-scale=1.0, viewport-fit=cover",
            },
        ],
    }));
};
