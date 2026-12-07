import tailwindcss from "@tailwindcss/vite";

// Video.js elements used by components/MediaVideoPlayer.vue.
const videoJsElements = new Set([
    "video-player",
    "media-container",
    "media-controls",
    "media-controls-group",
    "media-play-button",
    "media-pip-button",
    "media-fullscreen-button",
    "media-time",
    "media-time-slider",
    "media-slider-track",
    "media-slider-buffer",
    "media-slider-fill",
    "media-slider-thumb",
    "media-gesture",
    "media-hotkey",
    "dash-video",
    "hlsjs-video",
]);

const backendApiBaseUrl = process.env.NUXT_API_BASE_URL || "http://127.0.0.1:9400/api";

export default defineNuxtConfig({
    srcDir: "app",
    app: {
        head: {
            link: [{ rel: "icon", type: "image/svg+xml", href: "/logo.svg" }],
        },
    },
    experimental: {
        // Nuxt 5 drops Nitro's built-in auto-imports, but @nuxtjs/i18n's server runtime
        // still imports useRuntimeConfig from "#imports".
        nitroAutoImports: true,
    },
    compatibilityDate: "2026-10-27",
    ssr: true,
    vue: {
        compilerOptions: {
            isCustomElement: (tag) => videoJsElements.has(tag),
        },
    },
    devtools: { enabled: false },
    devServer: {
        port: 4000,
    },
    modules: ["@pinia/nuxt", "@nuxtjs/i18n", "@nuxtjs/color-mode"],
    colorMode: {
        classSuffix: "",
        storage: "cookie",
        storageKey: "stationary-color-mode",
        disableTransition: true,
    },
    // shadcn-vue components are imported explicitly; keep them out of auto-registration.
    components: [{ path: "~/components", ignore: ["ui/**"] }],
    i18n: {
        locales: [
            { code: "en-US", language: "en-US", file: "en-US.json", name: "English (US)" },
            { code: "en-GB", language: "en-GB", file: "en-GB.json", name: "English (UK)" },
            { code: "zh-Hans", language: "zh-Hans", file: "zh-Hans.json", name: "简体中文" },
            { code: "zh-Hant", language: "zh-Hant", file: "zh-Hant.json", name: "繁體中文" },
            { code: "ja-JP", language: "ja-JP", file: "ja-JP.json", name: "日本語" },
            { code: "de-DE", language: "de-DE", file: "de-DE.json", name: "Deutsch" },
            { code: "de-CH", language: "de-CH", file: "de-CH.json", name: "Deutsch (Schweiz)" },
            { code: "fr-FR", language: "fr-FR", file: "fr-FR.json", name: "Français" },
            { code: "ko-KR", language: "ko-KR", file: "ko-KR.json", name: "한국어" },
            { code: "pt-PT", language: "pt-PT", file: "pt-PT.json", name: "Português" },
            { code: "es-ES", language: "es-ES", file: "es-ES.json", name: "Español" },
            { code: "nl-NL", language: "nl-NL", file: "nl-NL.json", name: "Nederlands" },
        ],
        defaultLocale: "en-US",
        langDir: "../i18n/locales",
        strategy: "no_prefix",
    },
    vite: {
        plugins: [tailwindcss()],
        // Module workers, so a worker can import code-split dependencies (libheif in the HEIC decoder).
        worker: { format: "es" },
        optimizeDeps: {
            include: ["@vueuse/core", "@tanstack/vue-query", "@lucide/vue", "swiper/vue"],
        },
    },
    css: ["@/assets/css/main.css"],
    pinia: {
        storesDirs: ["./app/stores"],
    },
    // Dev only: the browser talks to a single origin, like the production gateway (Caddy / ingress).
    routeRules:
        process.env.NODE_ENV === "development"
            ? {
                  "/api/**": { proxy: `${backendApiBaseUrl}/**` },
              }
            : {},
    runtimeConfig: {
        // Server-side only: direct backend base URL, no browser involved.
        apiBaseUrl: backendApiBaseUrl,
        // Server-side only: the header the edge proxy sets to the visitor's IP (the API's CLIENT_IP_HEADER),
        // passed on with SSR requests so the API rate-limits the visitor rather than this server.
        clientIpHeader: "",
        public: {
            // Browser-facing API base URL (same-origin gateway).
            apiBaseUrl: process.env.NUXT_PUBLIC_API_BASE_URL || "/api",
            cdnBaseUrl: process.env.NUXT_PUBLIC_CDN_BASE_URL || "http://localhost:9400",
            turnstileSiteKey: process.env.NUXT_PUBLIC_TURNSTILE_SITE_KEY || "",
        },
    },
});
