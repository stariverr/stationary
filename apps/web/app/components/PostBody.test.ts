import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { Window } from "happy-dom";
import { initRatex, renderLatexToDisplayList } from "ratex-wasm";
import type { Post, PostContext, PostFormat } from "@/types/post";

let VueQueryPluginRef: unknown;
let createPiniaRef: (() => unknown) | null = null;

const APP_ROOT = resolve(import.meta.dir, "..");
const TEST_POST_ID = "11111111-1111-4111-8111-111111111111";
const PARENT_POST_ID = "22222222-2222-4222-8222-222222222222";
const THREAD_POST_ID = "33333333-3333-4333-8333-333333333333";
const TREE_POST_ID = "44444444-4444-4444-8444-444444444444";

let happyWindow: Window | null = null;
const originalUrlCalls: string[] = [];
let nextOriginalUrlResponse: string | null = "https://cdn.test/inline/original.png";
let mockImageDisplayMode: "preview" | "original" = "preview";

/**
 * Registers a scoped Bun plugin in this test run to compile `.vue` SFCs with `@vue/compiler-sfc` and stub Nuxt
 * auto-imports so we can mount the real components in `happy-dom` using `@vue/test-utils`.
 */
function setupVueTestEnvironment() {
    happyWindow = new Window({ url: "http://localhost:4000/posts/1" });
    Object.assign(globalThis, {
        window: happyWindow,
        document: happyWindow.document,
        HTMLElement: happyWindow.HTMLElement,
        HTMLImageElement: happyWindow.HTMLImageElement,
        HTMLCanvasElement: happyWindow.HTMLCanvasElement,
        Node: happyWindow.Node,
        Element: happyWindow.Element,
        Text: happyWindow.Text,
        Comment: happyWindow.Comment,
        SVGElement: happyWindow.SVGElement,
        Event: happyWindow.Event,
        KeyboardEvent: happyWindow.KeyboardEvent,
        PointerEvent: happyWindow.PointerEvent,
        TouchEvent: happyWindow.TouchEvent,
        MutationObserver: happyWindow.MutationObserver,
        ResizeObserver: class {
            observe() {}
            unobserve() {}
            disconnect() {}
        },
        navigator: happyWindow.navigator,
        getComputedStyle: happyWindow.getComputedStyle.bind(happyWindow),
        requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0),
        cancelAnimationFrame: (id: number) => clearTimeout(id),
    });

    // Earlier unit tests import `vue` before `document` exists, caching `doc = null` inside `@vue/runtime-dom`.
    // Refresh Vue/VTL CJS modules after binding `happy-dom` so DOM mounting works within the shared `bun test` process.
    for (const key of Object.keys(require.cache)) {
        if (
            key.includes("@vue/runtime-dom") ||
            key.includes("@vue+runtime-dom") ||
            key.includes("@vue/test-utils") ||
            key.includes("@vue+test-utils") ||
            key.includes("/vue/") ||
            key.includes("/vue@")
        ) {
            delete require.cache[key];
        }
    }

    const { ref } = require("vue") as typeof import("vue");
    const { storeToRefs } = require("pinia") as typeof import("pinia");

    // Nuxt runtime auto-imports used inside components
    const mockApiFetcher = async (path: string) => {
        if (path.includes("/inline-image/") && path.endsWith("/original-url")) {
            originalUrlCalls.push(path);
            return { success: true, code: 0, message: "ok", data: { url: nextOriginalUrlResponse } };
        }
        if (path.endsWith("/conversation") || path.endsWith("/conversation-replies")) {
            return { success: true, code: 0, message: "ok", data: { list: [], total: 0, page: 1, page_size: 10 } };
        }
        return { success: true, code: 0, message: "ok", data: { list: [] } };
    };
    Object.assign(globalThis, {
        useNuxtApp: () => ({ $api: mockApiFetcher }),
        useCookie: <T>(_name: string, opts?: { default?: () => T }) => ref(opts?.default ? opts.default() : undefined),
        useI18n: () => ({
            t: (key: string, params?: Record<string, unknown>) => (params ? `${key}:${JSON.stringify(params)}` : key),
        }),
        useRoute: () => ({ query: {}, params: {} }),
        useRouter: () => ({ push: async () => {}, replace: async () => {} }),
        storeToRefs,
        useSortStore: () => ({ mediaSort: ref(null) }),
        useLibraryStore: () => ({ selectedLibraryId: null }),
        useApi: mockApiFetcher,
        useApiClient: () => mockApiFetcher,
        getMediaTypeLabel: (type?: string | null) => type || "",
    });
}

let vuePluginRegistered = false;
async function ensureSfcPlugin() {
    if (vuePluginRegistered) return;
    vuePluginRegistered = true;

    const { compileScript, compileTemplate, parse } = await import("vue/compiler-sfc");
    const { plugin } = await import("bun");

    plugin({
        name: "vue-sfc-loader",
        setup(build) {
            // Stub Nuxt-only modules before resolving SFC imports
            build.onResolve({ filter: /^@\/stores\/layout$/ }, () => ({ path: "virtual:layout-store", namespace: "test-stub" }));
            build.onResolve({ filter: /^@\/composables\/useMediaFilters$/ }, () => ({
                path: "virtual:media-filters",
                namespace: "test-stub",
            }));
            build.onResolve({ filter: /^@\/queries\/(media|ratings)$/ }, (args) => ({
                path: `virtual:${args.path}`,
                namespace: "test-stub",
            }));
            build.onResolve({ filter: /^@\/queries\/posts$/ }, () => ({ path: "virtual:queries-posts", namespace: "test-stub" }));
            build.onResolve({ filter: /^@\/utils\/ratex$/ }, () => ({ path: "virtual:ratex", namespace: "test-stub" }));
            build.onResolve(
                { filter: /^@\/components\/(MediaInspector|MediaContextMenu|LivePhotoPlayer|MediaVideoPlayer)\.vue$/ },
                (args) => ({
                    path: `virtual:${args.path}`,
                    namespace: "test-stub",
                }),
            );

            build.onLoad({ filter: /.*/, namespace: "test-stub" }, (args) => {
                if (args.path === "virtual:layout-store") {
                    return {
                        contents: `export const useLayoutStore = () => ({ get imageDisplayMode() { return ${JSON.stringify(mockImageDisplayMode)} === "original" ? "original" : globalThis.__testImageDisplayMode ?? "preview"; } });`,
                        loader: "js",
                    };
                }
                if (args.path === "virtual:media-filters") {
                    return {
                        contents: `import { ref } from "vue";
                        export const useMediaFilters = () => ({ displayMode: ref("flat"), keyword: ref("") });
                        export const useMediaViewState = () => ({ selectedMediaId: ref(null), selectMedia: () => {} });`,
                        loader: "js",
                    };
                }
                if (args.path === "virtual:@/queries/media") {
                    return {
                        contents: `import { ref } from "vue";
                        export const useMediaListQuery = () => ({ medias: ref([]), refetch: () => {} });`,
                        loader: "js",
                    };
                }
                if (args.path === "virtual:@/queries/ratings") {
                    return {
                        contents: `import { ref } from "vue";
                        export const useMediaDetailQuery = () => ({ data: ref(null) });
                        export const usePrefetchMediaDetail = () => () => {};
                        export const useSetRating = () => ({ mutate: () => {} });`,
                        loader: "js",
                    };
                }
                if (args.path === "virtual:queries-posts") {
                    return {
                        contents: `import { ref } from "vue";
                        export const usePostConversationQuery = () => ({
                            data: ref(undefined),
                            isError: ref(false),
                            isSuccess: ref(true),
                            hasNextPage: ref(false),
                            isFetchingNextPage: ref(false),
                            fetchNextPage: () => {},
                            refetch: () => {},
                        });
                        export const usePostConversationRepliesQuery = () => ({
                            data: ref(undefined),
                            hasNextPage: ref(false),
                            isFetchingNextPage: ref(false),
                            fetchNextPage: () => {},
                        });
                        export async function fetchInlineImageOriginalUrl(api, postId, eid) {
                            const res = await api(\`/post/\${postId}/inline-image/\${encodeURIComponent(eid)}/original-url\`);
                            return res.data.url;
                        }`,
                        loader: "js",
                    };
                }
                if (args.path === "virtual:ratex") {
                    return {
                        contents: `export async function renderMathToCanvas(_canvas, latex) {
                            if (latex === "\\\\invalid") throw new Error("parse error");
                            return { widthPx: 40, heightPx: 20, depthPx: 4 };
                        }`,
                        loader: "js",
                    };
                }
                // Passthrough/minimal component stubs for MediaInspector/MediaContextMenu/players in MediaLightbox tests
                return {
                    contents: `import { defineComponent, h } from "vue";
                    export default defineComponent({ name: "StubComponent", setup(_, { slots }) { return () => h("div", { "data-stub": ${JSON.stringify(args.path)} }, slots.default?.()); } });`,
                    loader: "js",
                };
            });

            build.onLoad({ filter: /\.vue$/ }, async (args) => {
                const source = await Bun.file(args.path).text();
                const { descriptor } = parse(source, { filename: args.path });
                const id = `sfc-${Buffer.from(args.path).toString("hex").slice(0, 12)}`;
                const hasScript = Boolean(descriptor.script || descriptor.scriptSetup);
                let code = "";
                if (hasScript) {
                    const compiledScript = compileScript(descriptor, {
                        id,
                        inlineTemplate: true,
                        templateOptions: { compilerOptions: {} },
                    });
                    code = compiledScript.content;
                } else {
                    const tpl = compileTemplate({
                        id,
                        source: descriptor.template?.content ?? "",
                        filename: args.path,
                    });
                    code = `${tpl.code}\nexport default { render };`;
                }
                return { contents: code, loader: "ts" };
            });
        },
    });
}

const globalStubs = {
    NuxtLink: {
        props: ["to"],
        template: '<a class="nuxt-link" :data-to="JSON.stringify(to)"><slot /></a>',
    },
    LocalTime: {
        props: ["value"],
        template: '<time :datetime="value">{{ value }}</time>',
    },
    ClientOnly: {
        template: "<slot />",
    },
    NotesPanel: {
        template: "<div data-notes-panel />",
    },
    Button: {
        template: '<button type="button" v-bind="$attrs"><slot /></button>',
    },
};

const globalMocks = {
    $t: (key: string, params?: Record<string, unknown>) => (params ? `${key}:${JSON.stringify(params)}` : key),
};

describe("PostBody and reading components (Vue Test Utils)", () => {
    beforeAll(async () => {
        setupVueTestEnvironment();
        VueQueryPluginRef = (await import("@tanstack/vue-query")).VueQueryPlugin;
        createPiniaRef = (await import("pinia")).createPinia;
        await ensureSfcPlugin();
    });

    beforeEach(() => {
        originalUrlCalls.length = 0;
        nextOriginalUrlResponse = "https://cdn.test/inline/original.png";
        (globalThis as { __testImageDisplayMode?: string }).__testImageDisplayMode = "preview";
    });

    afterAll(() => {
        happyWindow?.close();
        for (const key of [
            "window",
            "document",
            "HTMLElement",
            "HTMLImageElement",
            "HTMLCanvasElement",
            "Node",
            "Element",
            "Text",
            "Comment",
            "SVGElement",
            "Event",
            "KeyboardEvent",
            "PointerEvent",
            "TouchEvent",
            "MutationObserver",
            "ResizeObserver",
            "navigator",
            "getComputedStyle",
            "useNuxtApp",
            "useCookie",
            "useI18n",
            "useRoute",
            "useRouter",
            "storeToRefs",
            "useSortStore",
            "useLibraryStore",
            "useApi",
            "useApiClient",
            "getMediaTypeLabel",
        ]) {
            Reflect.deleteProperty(globalThis, key);
        }
    });

    test("renders Markdown rich text, tables, strikethrough, formulas, and safe links", async () => {
        const { mount, flushPromises } = await import("@vue/test-utils");
        const PostBody = (await import("./PostBody.vue")).default;

        const md = [
            "# Main Title",
            "",
            "- Item A",
            "1. Step 1",
            "",
            "> Block quote",
            "",
            "Inline `code`, ~~strike~~, [safe](https://example.com), [mail](mailto:hi@example.com), and $E = mc^2$.",
            "",
            "$$",
            "\\frac{a}{b}",
            "$$",
            "",
            "| Col 1 | Col 2 |",
            "| --- | --- |",
            "| One | Two |",
            "",
            "```ts",
            "const a = 1;",
            "```",
        ].join("\n");

        const wrapper = mount(PostBody, {
            props: { description: md, format: "MARKDOWN" satisfies PostFormat },
            global: { mocks: globalMocks },
        });
        await flushPromises();

        expect(wrapper.find("h1").text()).toBe("Main Title");
        expect(wrapper.find("ul li").text()).toBe("Item A");
        expect(wrapper.find("ol li").text()).toBe("Step 1");
        expect(wrapper.find("blockquote").text()).toBe("Block quote");
        expect(wrapper.find("del").text()).toBe("strike");
        expect(wrapper.find("table thead th").text()).toBe("Col 1");
        expect(wrapper.find("table tbody td").text()).toBe("One");
        expect(wrapper.find("pre code").text()).toBe("const a = 1;");

        const links = wrapper.findAll("a");
        expect(links.map((a) => a.attributes("href"))).toEqual(["https://example.com", "mailto:hi@example.com"]);

        const mathNodes = wrapper.findAll('[role="math"]');
        expect(mathNodes.map((n) => n.attributes("aria-label"))).toEqual(["E = mc^2", "\\frac{a}{b}"]);
    });

    test("keeps TEXT bodies literal so *, #, _, ~~, $x$, and images do not parse", async () => {
        const { mount, flushPromises } = await import("@vue/test-utils");
        const PostBody = (await import("./PostBody.vue")).default;

        const text = "# Not heading *not italic* _under_ ~~del~~ $x^2$ ![img](inline:1)";
        const wrapper = mount(PostBody, {
            props: { description: text, format: "TEXT" satisfies PostFormat },
            global: { mocks: globalMocks },
        });
        await flushPromises();

        expect(wrapper.find("p").text()).toBe(text);
        expect(wrapper.find("h1").exists()).toBe(false);
        expect(wrapper.find("em").exists()).toBe(false);
        expect(wrapper.find("del").exists()).toBe(false);
        expect(wrapper.find("img").exists()).toBe(false);
        expect(wrapper.find('[role="math"]').exists()).toBe(false);
    });

    test("never executes or loads HTML, component syntax, external images, or non-http(s)/mailto links", async () => {
        const { mount, flushPromises } = await import("@vue/test-utils");
        const PostBody = (await import("./PostBody.vue")).default;

        const malicious = [
            "<script>window.__xss=1</script> <b>html</b>",
            "",
            "::alert\ncomponent\n::",
            "",
            "![ext](https://evil.com/tracker.png)",
            "",
            "![data](data:image/png;base64,AAAA)",
            "",
            "[js](javascript:alert(1)) [ftp](ftp://evil.com/a) [rel](/admin)",
        ].join("\n");

        const wrapper = mount(PostBody, {
            props: { description: malicious, format: "MARKDOWN" },
            global: { mocks: globalMocks },
        });
        await flushPromises();

        expect(wrapper.find("script").exists()).toBe(false);
        expect(wrapper.find("b").exists()).toBe(false);
        expect(wrapper.find("img").exists()).toBe(false);
        expect(wrapper.text()).toContain("<script>window.__xss=1</script>");
        expect(wrapper.text()).toContain("::alert");

        // External image turns into a link, never an <img>; ftp/javascript/relative links are never <a>.
        const anchors = wrapper.findAll("a");
        expect(anchors).toHaveLength(1);
        expect(anchors[0]!.attributes("href")).toBe("https://evil.com/tracker.png");
        expect(anchors[0]!.text()).toBe("ext");
        expect(wrapper.text()).toContain("ftp");
        expect(wrapper.text()).toContain("rel");
    });

    test("renders inline READING previews with reserved dimensions and placeholders when missing, without fetching originals", async () => {
        const { mount, flushPromises } = await import("@vue/test-utils");
        const PostBody = (await import("./PostBody.vue")).default;

        const md = [
            "![Ready caption](inline:ready-1)",
            "",
            "![Missing preview](inline:no-preview)",
            "",
            "![Pending download](inline:pending-1)",
            "",
            "![No entry](inline:unknown-eid)",
        ].join("\n");

        const wrapper = mount(PostBody, {
            props: {
                description: md,
                format: "MARKDOWN",
                inlineImages: {
                    "ready-1": {
                        status: "COMPLETED",
                        width: 2400,
                        height: 1600,
                        preview: { url: "https://cdn.test/reading/ready-1.avif", width: 1440, height: 960 },
                    },
                    "no-preview": {
                        status: "COMPLETED",
                        width: 1200,
                        height: 900,
                        preview: null,
                    },
                    "pending-1": {
                        status: "PENDING",
                        width: null,
                        height: null,
                        preview: null,
                    },
                },
            },
            global: { mocks: globalMocks },
        });
        await flushPromises();

        // Never auto-loads original URLs when rendering the body.
        expect(originalUrlCalls).toHaveLength(0);

        const imgs = wrapper.findAll("img");
        expect(imgs).toHaveLength(1);
        expect(imgs[0]!.attributes("src")).toBe("https://cdn.test/reading/ready-1.avif");
        expect(imgs[0]!.attributes("width")).toBe("1440");
        expect(imgs[0]!.attributes("height")).toBe("960");

        // Space reservation via max-width and aspect-ratio on ready and known-size placeholders
        const buttons = wrapper.findAll("button");
        expect(buttons).toHaveLength(3);
        expect(buttons[0]!.attributes("style")).toContain("max-width: 1440px");
        expect(buttons[0]!.attributes("style")).toContain("aspect-ratio: 1440 / 960");
        expect(buttons[1]!.attributes("style")).toContain("max-width: 1200px");
        expect(buttons[1]!.attributes("style")).toContain("aspect-ratio: 1200 / 900");

        expect(wrapper.text()).toContain("post_detail.reading.inline_image_preview_missing");
        expect(wrapper.text()).toContain("post_detail.reading.inline_image_loading");
        expect(wrapper.text()).toContain("post_detail.reading.inline_image_missing");

        // Clicking an inline image emits open-inline-image with eid and only entries known in inline_images
        await buttons[0]!.trigger("click");
        const emitted = wrapper.emitted("open-inline-image");
        expect(emitted).toHaveLength(1);
        expect(emitted![0]![0]).toBe("ready-1");
        expect((emitted![0]![1] as Array<{ eid: string }>).map((i) => i.eid)).toEqual(["ready-1", "no-preview", "pending-1"]);
    });

    test("renders Markdown bodies and forwards inline image opens across PostArticle, PostReadingColumn, and PostConversationNode", async () => {
        const { mount, flushPromises } = await import("@vue/test-utils");
        const PostReadingColumn = (await import("./PostReadingColumn.vue")).default;
        const PostConversationNode = (await import("./PostConversationNode.vue")).default;

        const inlineImages = {
            "img-1": {
                status: "COMPLETED" as const,
                width: 1600,
                height: 1200,
                preview: { url: "https://cdn.test/reading/img-1.avif", width: 1440, height: 1080 },
            },
        };

        const context: PostContext = {
            quotes: [],
            question: null,
            root: null,
            parents: [
                {
                    source: "ZHIHU",
                    eid: "p-parent",
                    url: null,
                    post: {
                        id: PARENT_POST_ID,
                        library_id: "lib-1",
                        kind: "QUESTION",
                        title: "Parent #literal",
                        excerpt: "Parent",
                        source: "ZHIHU",
                        tags: [],
                        author_name: "Parent Author",
                        author_avatar_url: null,
                        create_time: null,
                        published_time: null,
                        media: [],
                        type: "TEXT",
                        sync_status: "COMPLETED",
                        error_kind: null,
                        rating: null,
                        cover: null,
                        quote_cover: null,
                        reply_to: null,
                        description: "## Parent Heading\n\n![parent pic](inline:img-1)",
                        format: "MARKDOWN",
                        inline_images: inlineImages,
                    },
                },
            ],
            thread: [
                {
                    id: THREAD_POST_ID,
                    library_id: "lib-1",
                    kind: "ANSWER",
                    title: "Thread",
                    excerpt: "Thread",
                    source: "ZHIHU",
                    tags: [],
                    author_name: "Thread Author",
                    author_avatar_url: null,
                    create_time: null,
                    published_time: null,
                    media: [],
                    type: "TEXT",
                    sync_status: "COMPLETED",
                    error_kind: null,
                    rating: null,
                    cover: null,
                    quote_cover: null,
                    reply_to: null,
                    description: "**Thread bold** ![thread pic](inline:img-1)",
                    format: "MARKDOWN",
                    inline_images: inlineImages,
                },
            ],
        };

        const openedPost = {
            id: TEST_POST_ID,
            library_id: "lib-1",
            eid: "ans-1",
            kind: "ANSWER",
            title: "Opened",
            description: "# Opened Article\n\n![opened pic](inline:img-1)",
            format: "MARKDOWN",
            inline_images: inlineImages,
            source: "ZHIHU",
            platform: "UNKNOWN",
            author: "Opened Author",
            type: "TEXT",
        } as unknown as Post;

        const colWrapper = mount(PostReadingColumn, {
            props: {
                post: openedPost,
                media: [],
                mediaTotal: 0,
                context,
                isContextError: false,
            },
            global: { mocks: globalMocks, stubs: globalStubs, plugins: [VueQueryPluginRef as never] },
        });
        await flushPromises();

        expect(colWrapper.find("h2").text()).toBe("Parent Heading");
        expect(colWrapper.find("h1").text()).toBe("Opened Article");
        expect(colWrapper.find("strong").text()).toBe("Thread bold");

        const colButtons = colWrapper.findAll("button");
        expect(colButtons).toHaveLength(3);
        await colButtons[0]!.trigger("click");
        await colButtons[1]!.trigger("click");
        await colButtons[2]!.trigger("click");
        const colEmits = colWrapper.emitted("open-inline-image");
        expect(colEmits?.map((e) => [e[0], e[1]])).toEqual([
            [PARENT_POST_ID, "img-1"],
            [TEST_POST_ID, "img-1"],
            [THREAD_POST_ID, "img-1"],
        ]);

        // Conversation tree node from /conversation
        const treeWrapper = mount(PostConversationNode, {
            props: {
                node: {
                    kind: "post",
                    post: {
                        id: TREE_POST_ID,
                        library_id: "lib-1",
                        kind: "POST",
                        title: "Tree",
                        excerpt: "Tree",
                        source: "ZHIHU",
                        tags: [],
                        author_name: "Tree Author",
                        author_avatar_url: null,
                        create_time: null,
                        published_time: null,
                        media: [],
                        type: "TEXT",
                        sync_status: "COMPLETED",
                        error_kind: null,
                        rating: null,
                        cover: null,
                        quote_cover: null,
                        reply_to: null,
                        description: "Tree **md** ![tree pic](inline:img-1)",
                        format: "MARKDOWN",
                        inline_images: inlineImages,
                        is_context: false,
                        parent_id: null,
                    },
                    children: [],
                },
                depth: 1,
                railAbove: true,
                opened: { post: openedPost, media: [], mediaTotal: 0, quotes: [] },
            },
            global: { mocks: globalMocks, stubs: globalStubs, plugins: [VueQueryPluginRef as never] },
        });
        await flushPromises();

        expect(treeWrapper.find("strong").text()).toBe("md");
        await treeWrapper.find("button").trigger("click");
        expect(treeWrapper.emitted("open-inline-image")![0]!.slice(0, 2)).toEqual([TREE_POST_ID, "img-1"]);
    });

    test("MediaLightbox requests inline original URL only on View Original or zoom, never on preview open", async () => {
        const { mount, flushPromises } = await import("@vue/test-utils");
        const MediaLightbox = (await import("./MediaLightbox.vue")).default;

        const viewerSnapshots: Array<{ url: string | null | undefined; loadOriginal: boolean; hasDeferredOriginal: boolean | undefined }> =
            [];
        const LightboxStubs = {
            ...globalStubs,
            DialogRoot: { props: ["open"], template: '<div v-if="open"><slot /></div>' },
            DialogPortal: { template: "<div><slot /></div>" },
            DialogContent: { template: "<div><slot /></div>" },
            DialogTitle: { template: "<div><slot /></div>" },
            DialogDescription: { template: "<div><slot /></div>" },
            Swiper: { template: "<div><slot /></div>" },
            SwiperSlide: { template: "<div><slot /></div>" },
            OriginalImageControl: {
                props: ["show", "isLoading"],
                emits: ["request"],
                template: '<button v-if="show" data-view-original @click="$emit(\'request\')">View Original</button>',
            },
            UniversalMediaViewer: {
                props: ["media", "loadOriginal", "preview"],
                emits: ["update:load-original", "original-state-change", "zoom-change", "fit-scale-change"],
                setup(
                    props: { media?: { url?: string | null; hasDeferredOriginal?: boolean } | null; loadOriginal?: boolean },
                    { emit }: { emit: (event: string, ...args: unknown[]) => void },
                ) {
                    const { watch, onMounted, h } = require("vue") as typeof import("vue");
                    watch(
                        () => props.media,
                        (val) => {
                            if (val) {
                                viewerSnapshots.push({
                                    url: val.url,
                                    loadOriginal: Boolean(props.loadOriginal),
                                    hasDeferredOriginal: val.hasDeferredOriginal,
                                });
                            }
                        },
                        { immediate: true },
                    );
                    onMounted(() => emit("original-state-change", "preview"));
                    return () => h("div", { "data-viewer": "", "data-url": props.media?.url || "" });
                },
            },
        };

        const items = [
            {
                eid: "inline-1",
                alt: "First inline",
                image: {
                    status: "COMPLETED" as const,
                    width: 2880,
                    height: 1800,
                    preview: { url: "https://cdn.test/reading/inline-1.avif", width: 1440, height: 900 },
                },
            },
        ];

        const wrapper = mount(MediaLightbox, {
            props: {
                inline: { postId: TEST_POST_ID, eid: "inline-1", items },
            },
            global: { mocks: globalMocks, stubs: LightboxStubs, plugins: [VueQueryPluginRef as never, createPiniaRef!() as never] },
        });
        await flushPromises();

        // Opening with READING preview does NOT fetch /original-url and hides MediaInspector.
        expect(originalUrlCalls).toHaveLength(0);
        expect(wrapper.find('[data-stub*="MediaInspector"]').exists()).toBe(false);
        expect(viewerSnapshots.at(-1)?.url).toBeNull();
        expect(viewerSnapshots.at(-1)?.hasDeferredOriginal).toBe(true);

        // Clicking "View Original" fetches /post/:id/inline-image/:eid/original-url once.
        const viewOriginalBtn = wrapper.find("[data-view-original]");
        expect(viewOriginalBtn.exists()).toBe(true);
        await viewOriginalBtn.trigger("click");
        await flushPromises();

        expect(originalUrlCalls).toEqual([`/post/${TEST_POST_ID}/inline-image/inline-1/original-url`]);
        expect(wrapper.find("[data-viewer]").attributes("data-url")).toBe("https://cdn.test/inline/original.png");

        // Zooming past the preview on a fresh inline image also requests /original-url on demand.
        originalUrlCalls.length = 0;
        const wrapper2 = mount(MediaLightbox, {
            props: {
                inline: {
                    postId: TEST_POST_ID,
                    eid: "inline-2",
                    items: [
                        {
                            eid: "inline-2",
                            alt: "Zoomed",
                            image: {
                                status: "COMPLETED",
                                width: 3000,
                                height: 2000,
                                preview: { url: "https://cdn.test/reading/inline-2.avif", width: 1440, height: 960 },
                            },
                        },
                    ],
                },
            },
            global: { mocks: globalMocks, stubs: LightboxStubs, plugins: [VueQueryPluginRef as never, createPiniaRef!() as never] },
        });
        await flushPromises();
        expect(originalUrlCalls).toHaveLength(0);

        wrapper2.findComponent(LightboxStubs.UniversalMediaViewer).vm.$emit("update:load-original", true);
        await flushPromises();
        expect(originalUrlCalls).toEqual([`/post/${TEST_POST_ID}/inline-image/inline-2/original-url`]);

        // When preview is missing (null), opening in the lightbox fetches /original-url on demand.
        originalUrlCalls.length = 0;
        nextOriginalUrlResponse = null;
        const wrapper3 = mount(MediaLightbox, {
            props: {
                inline: {
                    postId: TEST_POST_ID,
                    eid: "inline-missing-preview",
                    items: [
                        {
                            eid: "inline-missing-preview",
                            alt: "No preview",
                            image: {
                                status: "COMPLETED",
                                width: 1000,
                                height: 800,
                                preview: null,
                            },
                        },
                    ],
                },
            },
            global: { mocks: globalMocks, stubs: LightboxStubs, plugins: [VueQueryPluginRef as never, createPiniaRef!() as never] },
        });
        await flushPromises();
        expect(originalUrlCalls).toEqual([`/post/${TEST_POST_ID}/inline-image/inline-missing-preview/original-url`]);
        expect(wrapper3.find("[data-viewer]").attributes("data-url")).toBe("");
    });
});

describe("RaTeX WASM formula rendering", () => {
    test("renders inline and display TeX formulas via ratex-wasm", async () => {
        const wasmPkgPath = resolve(APP_ROOT, "../node_modules/ratex-wasm/pkg/ratex_wasm.js");
        const wasmPath = resolve(APP_ROOT, "../node_modules/ratex-wasm/pkg/ratex_wasm_bg.wasm");
        const ratexPkg = await import(wasmPkgPath);
        const wasmBytes = await Bun.file(wasmPath).arrayBuffer();
        await initRatex(async () => {
            ratexPkg.initSync({ module: wasmBytes });
            return ratexPkg;
        });

        const inlineList = renderLatexToDisplayList("E = mc^2", { displayMode: false, color: { r: 0, g: 0, b: 0, a: 1 } });
        expect(inlineList.width).toBeGreaterThan(0);
        expect(inlineList.items.length).toBeGreaterThan(0);

        const blockList = renderLatexToDisplayList("\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}", {
            displayMode: true,
            color: { r: 0.1, g: 0.1, b: 0.1, a: 1 },
        });
        expect(blockList.width).toBeGreaterThan(0);
        expect(blockList.height + blockList.depth).toBeGreaterThan(0);
    });
});

describe("12-locale coverage for post_detail.reading inline image keys", () => {
    test("all 12 locales define every new post_detail.reading key", async () => {
        const localesDir = resolve(APP_ROOT, "../i18n/locales");
        const files = readdirSync(localesDir).filter((file) => file.endsWith(".json"));
        expect(files).toHaveLength(12);

        const requiredKeys = [
            "open_inline_image",
            "inline_image_loading",
            "inline_image_failed",
            "inline_image_preview_missing",
            "inline_image_missing",
            "inline_image_unavailable",
            "inline_image_not_downloaded",
        ];

        for (const file of files) {
            const json = await Bun.file(resolve(localesDir, file)).json();
            for (const key of requiredKeys) {
                expect(typeof json.post_detail?.reading?.[key]).toBe("string");
                expect(json.post_detail.reading[key].length).toBeGreaterThan(0);
            }
        }
    });
});
