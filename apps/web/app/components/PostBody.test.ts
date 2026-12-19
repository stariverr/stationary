import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, storeToRefs } from "pinia";
import { h, onMounted, ref } from "vue";
import { compileScript, compileTemplate, parse } from "vue/compiler-sfc";
import type { ApiPostDetail, ApiPostListItem, InlineImage, Post, PostContext, PostCover, PostFormat } from "@/types/post";

const APP_ROOT = resolve(import.meta.dir, "..");
const TEST_POST_ID = "11111111-1111-4111-8111-111111111111";
const PARENT_POST_ID = "22222222-2222-4222-8222-222222222222";
const THREAD_POST_ID = "33333333-3333-4333-8333-333333333333";
const TREE_POST_ID = "44444444-4444-4444-8444-444444444444";
const QUESTION_POST_ID = "55555555-5555-4555-8555-555555555555";
const ANSWER_1_ID = "66666666-6666-4666-8666-666666666666";
const ANSWER_2_ID = "77777777-7777-4777-8777-777777777777";
const ARTICLE_POST_ID = "88888888-8888-4888-8888-888888888888";

const originalUrlCalls: string[] = [];
const detailCalls: string[] = [];
let nextOriginalUrlResponse: string | null = "https://cdn.test/inline/original.png";
let nextCoverOriginalUrlResponse: string | null = "https://cdn.test/cover/original.png";
let mockAnswerItems: ApiPostListItem[] = [];
let mockAnswerDetails: Record<string, ApiPostDetail> = {};

function setupNuxtGlobals() {
    const mockApiFetcher = async (path: string, opts?: { query?: { page?: number; page_size?: number } }) => {
        if (path.includes("/inline-image/") && path.endsWith("/original-url")) {
            originalUrlCalls.push(path);
            return { success: true, code: 0, message: "ok", data: { url: nextOriginalUrlResponse } };
        }
        if (path.endsWith("/cover/original-url")) {
            originalUrlCalls.push(path);
            return { success: true, code: 0, message: "ok", data: { url: nextCoverOriginalUrlResponse } };
        }
        if (path.endsWith("/answers")) {
            const page = opts?.query?.page ?? 1;
            const pageSize = opts?.query?.page_size ?? 20;
            const slice = mockAnswerItems.slice((page - 1) * pageSize, page * pageSize);
            return {
                success: true,
                code: 0,
                message: "ok",
                data: { list: slice, total: mockAnswerItems.length, page, page_size: pageSize },
            };
        }
        if (path.startsWith("/post/detail/")) {
            const id = path.slice("/post/detail/".length);
            detailCalls.push(id);
            const detail = mockAnswerDetails[id];
            if (!detail) throw new Error(`Missing mock detail for ${id}`);
            return { success: true, code: 0, message: "ok", data: detail };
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

let sfcPluginRegistered = false;
async function ensureSfcPlugin() {
    if (sfcPluginRegistered) return;
    sfcPluginRegistered = true;
    const { plugin } = await import("bun");

    plugin({
        name: "vue-sfc-loader",
        setup(build) {
            /*
             * Bun runs every test file in one process and a plugin cannot be removed, so a stub resolved for any importer
             * would replace the real module in test files that run later. Stub only what the components under test import.
             */
            const stubForSfc = (path: string) => (args: { importer: string }) =>
                args.importer.endsWith(".vue") ? { path, namespace: "test-stub" } : undefined;
            build.onResolve({ filter: /^@\/stores\/layout$/ }, stubForSfc("virtual:layout-store"));
            build.onResolve({ filter: /^@\/composables\/useMediaFilters$/ }, stubForSfc("virtual:media-filters"));
            build.onResolve({ filter: /^@\/queries\/(media|ratings)$/ }, (args) => stubForSfc(`virtual:${args.path}`)(args));
            build.onResolve({ filter: /^@\/queries\/posts$/ }, stubForSfc("virtual:queries-posts"));
            build.onResolve(
                { filter: /^@\/components\/(MediaInspector|MediaContextMenu|LivePhotoPlayer|MediaVideoPlayer)\.vue$/ },
                (args) => stubForSfc(`virtual:${args.path}`)(args),
            );

            build.onLoad({ filter: /.*/, namespace: "test-stub" }, (args) => {
                if (args.path === "virtual:layout-store") {
                    return { contents: `export const useLayoutStore = () => ({ imageDisplayMode: "preview" });`, loader: "js" };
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
                        contents: `import { ref } from "vue"; export const useMediaListQuery = () => ({ medias: ref([]), refetch: () => {} });`,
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
                        contents: `import { computed, ref, toValue } from "vue";
                        import { useInfiniteQuery, useQuery } from "@tanstack/vue-query";
                        export const usePostConversationQuery = () => ({
                            data: ref(undefined), isError: ref(false), isSuccess: ref(true),
                            hasNextPage: ref(false), isFetchingNextPage: ref(false), fetchNextPage: () => {}, refetch: () => {},
                        });
                        export const usePostConversationRepliesQuery = () => ({
                            data: ref(undefined), hasNextPage: ref(false), isFetchingNextPage: ref(false), fetchNextPage: () => {},
                        });
                        export function usePostAnswersQuery(postId, enabled = true) {
                            const api = useApiClient();
                            return useInfiniteQuery({
                                queryKey: computed(() => ["posts", "answers", toValue(postId)]),
                                enabled: computed(() => !!toValue(postId) && toValue(enabled)),
                                initialPageParam: 1,
                                queryFn: async ({ pageParam }) => {
                                    const res = await api(\`/post/\${toValue(postId)}/answers\`, { query: { page: pageParam, page_size: 20 } });
                                    return res.data;
                                },
                                getNextPageParam: (last) => (last.page * last.page_size < last.total ? last.page + 1 : undefined),
                            });
                        }
                        export function usePostDetailQuery(postId) {
                            const api = useApiClient();
                            return useQuery({
                                queryKey: computed(() => ["posts", "detail", toValue(postId)]),
                                enabled: computed(() => !!toValue(postId)),
                                queryFn: async () => {
                                    const res = await api(\`/post/detail/\${toValue(postId)}\`);
                                    return res.data;
                                },
                            });
                        }
                        export async function fetchInlineImageOriginalUrl(api, postId, eid) {
                            const res = await api(\`/post/\${postId}/inline-image/\${encodeURIComponent(eid)}/original-url\`);
                            return res.data.url;
                        }
                        export async function fetchPostCoverOriginalUrl(api, postId) {
                            const res = await api(\`/post/\${postId}/cover/original-url\`);
                            return res.data.url;
                        }`,
                        loader: "js",
                    };
                }
                return {
                    contents: `import { defineComponent, h } from "vue";
                    export default defineComponent({ name: "StubComponent", setup(_, { slots }) { return () => h("div", { "data-stub": ${JSON.stringify(args.path)} }, slots.default?.()); } });`,
                    loader: "js",
                };
            });

            build.onLoad({ filter: /\.css$/ }, () => ({ contents: "", loader: "js" }));

            build.onLoad({ filter: /\.vue$/ }, async (args) => {
                const source = await Bun.file(args.path).text();
                const { descriptor } = parse(source, { filename: args.path });
                const id = `sfc-${Buffer.from(args.path).toString("hex").slice(0, 12)}`;
                if (descriptor.script || descriptor.scriptSetup) {
                    const compiledScript = compileScript(descriptor, {
                        id,
                        inlineTemplate: true,
                        templateOptions: { compilerOptions: {} },
                    });
                    return { contents: compiledScript.content, loader: "ts" };
                }
                const tpl = compileTemplate({ id, source: descriptor.template?.content ?? "", filename: args.path });
                return { contents: `${tpl.code}\nexport default { render };`, loader: "ts" };
            });
        },
    });
}

const globalStubs = {
    NuxtLink: { props: ["to"], template: '<a class="nuxt-link" :data-to="JSON.stringify(to)"><slot /></a>' },
    LocalTime: { props: ["value"], template: '<time :datetime="value">{{ value }}</time>' },
    ClientOnly: { template: "<slot />" },
    NotesPanel: { template: "<div data-notes-panel />" },
    Button: { template: '<button type="button" v-bind="$attrs"><slot /></button>' },
};

const globalMocks = {
    $t: (key: string, params?: Record<string, unknown>) => (params ? `${key}:${JSON.stringify(params)}` : key),
};

function makeInlineImage(previewWidth = 1440, previewHeight = 960): InlineImage {
    return {
        status: "COMPLETED",
        width: 2880,
        height: 1920,
        preview: { url: "https://cdn.test/reading/img.avif", width: previewWidth, height: previewHeight },
    };
}

function makeBasePost(
    id: string,
    description: string,
    format: PostFormat,
    inlineImages: Record<string, InlineImage>,
    kind: Post["kind"] = "POST",
): Post {
    return {
        id,
        library_id: "lib-1",
        eid: `eid-${id}`,
        kind,
        title: "Post Title",
        description,
        format,
        inline_images: inlineImages,
        source: "ZHIHU",
        platform: "UNKNOWN",
        author: "Author",
        type: "TEXT",
    } as unknown as Post;
}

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
        setup(props: { media?: { url?: string | null } | null }, { emit }: { emit: (event: string, ...args: unknown[]) => void }) {
            onMounted(() => emit("original-state-change", "preview"));
            return () => h("div", { "data-viewer": "", "data-url": props.media?.url || "" });
        },
    },
};

describe("PostBody and reading components (Vue Test Utils)", () => {
    beforeAll(async () => {
        setupNuxtGlobals();
        await ensureSfcPlugin();
    });

    beforeEach(() => {
        originalUrlCalls.length = 0;
        detailCalls.length = 0;
        nextOriginalUrlResponse = "https://cdn.test/inline/original.png";
        nextCoverOriginalUrlResponse = "https://cdn.test/cover/original.png";
        mockAnswerItems = [];
        mockAnswerDetails = {};
    });

    afterAll(() => {
        for (const key of [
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

    test("renders KaTeX formulas via @comark/plugin-katex/vue for MARKDOWN and keeps TEXT literal", async () => {
        const PostBody = (await import("./PostBody.vue")).default;

        const mdWrapper = mount(PostBody, {
            props: { description: "Energy $E = mc^2$\n\n$$\n\\frac{a}{b}\n$$", format: "MARKDOWN" satisfies PostFormat },
            global: { mocks: globalMocks },
        });
        // Wait for the lazy @comark/plugin-katex/vue component and stylesheet imports to finish resolving.
        for (let i = 0; i < 50; i++) {
            await flushPromises();
            if (mdWrapper.findAll(".katex").length >= 2) break;
            await new Promise((resolve) => setTimeout(resolve, 10));
        }

        expect(mdWrapper.findAll(".katex").length).toBeGreaterThanOrEqual(2);
        expect(mdWrapper.find(".math.inline").exists()).toBe(true);
        expect(mdWrapper.find(".math.block").exists()).toBe(true);

        const text = "# Literal $x^2$ ![img](inline:1)";
        const textWrapper = mount(PostBody, {
            props: { description: text, format: "TEXT" satisfies PostFormat },
            global: { mocks: globalMocks },
        });
        await flushPromises();

        expect(textWrapper.find("p").text()).toBe(text);
        expect(textWrapper.find(".katex").exists()).toBe(false);
        expect(textWrapper.find("img").exists()).toBe(false);
    });

    test("renders rangi-highlighted code blocks and Pele Mermaid diagrams, falling back to code on invalid diagrams", async () => {
        const PostBody = (await import("./PostBody.vue")).default;

        const md = [
            "```ts",
            "const answer = 42;",
            "console.log(answer);",
            "```",
            "",
            "```mermaid",
            "flowchart TD",
            "  A[Start] --> B[End]",
            "```",
            "",
            "```mermaid",
            "not a valid diagram %%%",
            "```",
        ].join("\n");

        const written: string[] = [];
        const originalClipboard = navigator.clipboard;
        Object.defineProperty(navigator, "clipboard", {
            configurable: true,
            value: {
                writeText: async (text: string) => {
                    written.push(text);
                },
            },
        });

        try {
            const wrapper = mount(PostBody, {
                props: { description: md, format: "MARKDOWN" satisfies PostFormat },
                global: { mocks: globalMocks },
            });
            await flushPromises();
            // Wait for Pele lazy diagram module load and mountAsync completion without a fixed delay.
            for (let i = 0; i < 50; i++) {
                await flushPromises();
                if (wrapper.find(".post-prose-mermaid svg").exists() && wrapper.text().includes("not a valid diagram %%%")) break;
                await new Promise((resolve) => setTimeout(resolve, 10));
            }

            expect(wrapper.find(".post-prose-codeblock-header").text()).toContain("ts");
            expect(wrapper.find("pre.shiki.shj-lang-ts").exists()).toBe(true);
            expect(wrapper.find("pre.shiki span[style*='--shiki-dark']").exists()).toBe(true);
            expect(wrapper.findAll("pre.shiki .line")).toHaveLength(2);

            const copyBtn = wrapper.find(".post-prose-codeblock-copy");
            expect(copyBtn.exists()).toBe(true);
            await copyBtn.trigger("click");
            await flushPromises();
            expect(written).toEqual(["const answer = 42;\nconsole.log(answer);"]);
            expect(copyBtn.text()).toContain("post_detail.reading.code_copied");

            const mermaidSvg = wrapper.find(".post-prose-mermaid svg");
            expect(mermaidSvg.exists()).toBe(true);
            expect(wrapper.text()).toContain("not a valid diagram %%%");
        } finally {
            Object.defineProperty(navigator, "clipboard", {
                configurable: true,
                value: originalClipboard,
            });
        }
    });

    test("renders inline READING previews with reserved dimensions and placeholders, opening lightbox on click without fetching originals", async () => {
        const PostBody = (await import("./PostBody.vue")).default;

        const md = [
            "![Ready](inline:ready-1)",
            "",
            "![Missing preview](inline:no-preview)",
            "",
            "![Pending](inline:pending-1)",
            "",
            "![Absent](inline:unknown-eid)",
        ].join("\n\n");

        const wrapper = mount(PostBody, {
            props: {
                description: md,
                format: "MARKDOWN",
                inlineImages: {
                    "ready-1": makeInlineImage(1440, 960),
                    "no-preview": { status: "COMPLETED", width: 1200, height: 900, preview: null },
                    "pending-1": { status: "PENDING", width: null, height: null, preview: null },
                },
            },
            global: { mocks: globalMocks },
        });
        await flushPromises();

        expect(originalUrlCalls).toHaveLength(0);

        const imgs = wrapper.findAll("img");
        expect(imgs).toHaveLength(1);
        expect(imgs[0]!.attributes("src")).toBe("https://cdn.test/reading/img.avif");
        expect(imgs[0]!.attributes("width")).toBe("1440");
        expect(imgs[0]!.attributes("height")).toBe("960");

        const buttons = wrapper.findAll("button");
        expect(buttons).toHaveLength(3);
        expect(buttons[0]!.attributes("style")).toContain("max-width: 1440px");
        expect(buttons[0]!.attributes("style")).toContain("aspect-ratio: 1440 / 960");
        expect(buttons[1]!.attributes("style")).toContain("max-width: 1200px");
        expect(buttons[1]!.attributes("style")).toContain("aspect-ratio: 1200 / 900");

        expect(wrapper.text()).toContain("post_detail.reading.inline_image_preview_missing");
        expect(wrapper.text()).toContain("post_detail.reading.inline_image_loading");
        expect(wrapper.text()).toContain("post_detail.reading.inline_image_missing");

        await buttons[0]!.trigger("click");
        const emitted = wrapper.emitted("open-inline-image");
        expect(emitted).toHaveLength(1);
        expect(emitted![0]![0]).toBe("ready-1");
        expect((emitted![0]![1] as Array<{ eid: string }>).map((i) => i.eid)).toEqual(["ready-1", "no-preview", "pending-1"]);
    });

    test("forwards inline image opens across PostReadingColumn and PostConversationNode", async () => {
        const PostReadingColumn = (await import("./PostReadingColumn.vue")).default;
        const PostConversationNode = (await import("./PostConversationNode.vue")).default;

        const inlineImages = { "img-1": makeInlineImage(1440, 1080) };
        const openedPost = makeBasePost(TEST_POST_ID, "# Opened\n\n![opened](inline:img-1)", "MARKDOWN", inlineImages);

        const context: PostContext = {
            quotes: [],
            question: null,
            root: null,
            parents: [
                {
                    source: "ZHIHU",
                    eid: "p-parent",
                    url: null,
                    post: { ...makeBasePost(PARENT_POST_ID, "## Parent\n\n![p](inline:img-1)", "MARKDOWN", inlineImages) } as never,
                },
            ],
            thread: [{ ...makeBasePost(THREAD_POST_ID, "**Thread** ![t](inline:img-1)", "MARKDOWN", inlineImages) } as never],
        };

        const colWrapper = mount(PostReadingColumn, {
            props: { post: openedPost, media: [], mediaTotal: 0, context, isContextError: false },
            global: { mocks: globalMocks, stubs: globalStubs, plugins: [VueQueryPlugin] },
        });
        await flushPromises();

        const colButtons = colWrapper.findAll("button");
        expect(colButtons).toHaveLength(3);
        for (const btn of colButtons) await btn.trigger("click");
        expect(colWrapper.emitted("open-inline-image")?.map((e) => [e[0], e[1]])).toEqual([
            [PARENT_POST_ID, "img-1"],
            [TEST_POST_ID, "img-1"],
            [THREAD_POST_ID, "img-1"],
        ]);

        const treeWrapper = mount(PostConversationNode, {
            props: {
                node: {
                    kind: "post",
                    post: {
                        ...makeBasePost(TREE_POST_ID, "Tree ![n](inline:img-1)", "MARKDOWN", inlineImages),
                        is_context: false,
                        parent_id: null,
                    } as never,
                    children: [],
                },
                depth: 1,
                railAbove: true,
                opened: { post: openedPost, media: [], mediaTotal: 0, quotes: [] },
            },
            global: { mocks: globalMocks, stubs: globalStubs, plugins: [VueQueryPlugin] },
        });
        await flushPromises();

        await treeWrapper.find("button").trigger("click");
        expect(treeWrapper.emitted("open-inline-image")![0]!.slice(0, 2)).toEqual([TREE_POST_ID, "img-1"]);
    });

    test("MediaLightbox requests inline original URL only on View Original, zoom, or missing preview", async () => {
        const MediaLightbox = (await import("./MediaLightbox.vue")).default;

        const wrapper = mount(MediaLightbox, {
            props: {
                inline: { postId: TEST_POST_ID, eid: "inline-1", items: [{ eid: "inline-1", alt: "First", image: makeInlineImage() }] },
            },
            global: { mocks: globalMocks, stubs: LightboxStubs, plugins: [VueQueryPlugin, createPinia()] },
        });
        await flushPromises();

        expect(originalUrlCalls).toHaveLength(0);
        expect(wrapper.find('[data-stub*="MediaInspector"]').exists()).toBe(false);

        await wrapper.find("[data-view-original]").trigger("click");
        await flushPromises();
        expect(originalUrlCalls).toEqual([`/post/${TEST_POST_ID}/inline-image/inline-1/original-url`]);
        expect(wrapper.find("[data-viewer]").attributes("data-url")).toBe("https://cdn.test/inline/original.png");

        // Zoom upgrade requests original URL on demand.
        originalUrlCalls.length = 0;
        const zoomWrapper = mount(MediaLightbox, {
            props: {
                inline: { postId: TEST_POST_ID, eid: "inline-2", items: [{ eid: "inline-2", alt: "Zoom", image: makeInlineImage() }] },
            },
            global: { mocks: globalMocks, stubs: LightboxStubs, plugins: [VueQueryPlugin, createPinia()] },
        });
        await flushPromises();
        expect(originalUrlCalls).toHaveLength(0);
        zoomWrapper.findComponent(LightboxStubs.UniversalMediaViewer).vm.$emit("update:load-original", true);
        await flushPromises();
        expect(originalUrlCalls).toEqual([`/post/${TEST_POST_ID}/inline-image/inline-2/original-url`]);

        // Missing preview falls back to original URL immediately.
        originalUrlCalls.length = 0;
        nextOriginalUrlResponse = null;
        const noPreviewWrapper = mount(MediaLightbox, {
            props: {
                inline: {
                    postId: TEST_POST_ID,
                    eid: "inline-missing-preview",
                    items: [
                        {
                            eid: "inline-missing-preview",
                            alt: "No preview",
                            image: { status: "COMPLETED", width: 1000, height: 800, preview: null },
                        },
                    ],
                },
            },
            global: { mocks: globalMocks, stubs: LightboxStubs, plugins: [VueQueryPlugin, createPinia()] },
        });
        await flushPromises();
        expect(originalUrlCalls).toEqual([`/post/${TEST_POST_ID}/inline-image/inline-missing-preview/original-url`]);
        expect(noPreviewWrapper.find("[data-viewer]").attributes("data-url")).toBe("");
    });

    test("defines post_detail.reading inline image keys in all 12 locales", async () => {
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
            "open_cover",
            "answers",
            "answers_loading",
            "answers_load_error",
            "no_answers",
            "show_more",
            "show_less",
            "loading_answer",
            "answer_load_error",
            "copy_code",
            "code_copied",
        ];

        for (const file of files) {
            const json = await Bun.file(resolve(localesDir, file)).json();
            expect(typeof json.platforms?.ZHIHU).toBe("string");
            expect(json.platforms.ZHIHU.length).toBeGreaterThan(0);
            for (const key of requiredKeys) {
                expect(typeof json.post_detail?.reading?.[key]).toBe("string");
                expect(json.post_detail.reading[key].length).toBeGreaterThan(0);
            }
        }
    });

    test("renders an answer under its saved question with description clamped to three lines, or an external link card when unsaved", async () => {
        const PostReadingColumn = (await import("./PostReadingColumn.vue")).default;

        const answerPost = makeBasePost(TEST_POST_ID, "Full answer body.", "TEXT", {}, "ANSWER");
        const savedContext: PostContext = {
            quotes: [],
            question: {
                source: "ZHIHU",
                eid: "q-1",
                url: "https://www.zhihu.com/question/1",
                post: {
                    ...makeBasePost(QUESTION_POST_ID, "Long question details line one.", "TEXT", {}),
                    title: "Why does the ocean look blue?",
                } as never,
            },
            root: null,
            parents: [],
            thread: [],
        };

        const savedWrapper = mount(PostReadingColumn, {
            props: { post: answerPost, media: [], mediaTotal: 0, context: savedContext, isContextError: false },
            global: { mocks: globalMocks, stubs: globalStubs, plugins: [VueQueryPlugin] },
        });
        await flushPromises();

        expect(savedWrapper.text()).toContain("Why does the ocean look blue?");
        expect(savedWrapper.text()).toContain("Long question details line one.");
        expect(savedWrapper.text()).toContain("Full answer body.");
        expect(savedWrapper.find(".line-clamp-3").exists()).toBe(true);
        const questionLink = savedWrapper.find("a.nuxt-link");
        expect(questionLink.attributes("data-to")).toContain(QUESTION_POST_ID);

        const unsavedContext: PostContext = {
            quotes: [],
            question: {
                source: "ZHIHU",
                eid: "q-missing",
                url: "https://www.zhihu.com/question/999",
                post: null,
            },
            root: null,
            parents: [],
            thread: [],
        };

        const unsavedWrapper = mount(PostReadingColumn, {
            props: { post: answerPost, media: [], mediaTotal: 0, context: unsavedContext, isContextError: false },
            global: { mocks: globalMocks, stubs: globalStubs, plugins: [VueQueryPlugin] },
        });
        await flushPromises();

        const externalLink = unsavedWrapper.find('a[href="https://www.zhihu.com/question/999"]');
        expect(externalLink.exists()).toBe(true);
        expect(externalLink.text()).toContain("post_detail.context.not_saved");
        expect(unsavedWrapper.text()).toContain("Full answer body.");
    });

    test("renders a question in full followed by its saved answers, expanding full body in place on Show more", async () => {
        const PostReadingColumn = (await import("./PostReadingColumn.vue")).default;

        const questionPost: Post = {
            ...makeBasePost(QUESTION_POST_ID, "Full **question** details.", "MARKDOWN", {}),
            kind: "QUESTION",
            title: "How do rainbows form?",
            author: null,
            author_name: "",
        };

        mockAnswerItems = [
            {
                id: ANSWER_1_ID,
                library_id: "lib-1",
                kind: "ANSWER",
                title: "How do rainbows form?",
                excerpt: "Clamped excerpt of the first answer.",
                source: "ZHIHU",
                tags: [],
                author_name: "Alice",
                author_avatar_url: null,
                create_time: "2026-01-01T00:00:00Z",
                published_time: "2026-01-01T00:00:00Z",
                media: [],
                type: "TEXT",
                sync_status: "COMPLETED",
                error_kind: null,
                rating: null,
                cover: null,
                quote_cover: null,
                reply_to: null,
            },
            {
                id: ANSWER_2_ID,
                library_id: "lib-1",
                kind: "ANSWER",
                title: "How do rainbows form?",
                excerpt: "Second answer excerpt.",
                source: "ZHIHU",
                tags: [],
                author_name: "Bob",
                author_avatar_url: null,
                create_time: "2026-01-02T00:00:00Z",
                published_time: "2026-01-02T00:00:00Z",
                media: [],
                type: "TEXT",
                sync_status: "COMPLETED",
                error_kind: null,
                rating: null,
                cover: null,
                quote_cover: null,
                reply_to: null,
            },
        ];

        mockAnswerDetails[ANSWER_1_ID] = {
            ...mockAnswerItems[0]!,
            eid: "eid-ans-1",
            url: "https://www.zhihu.com/question/1/answer/1",
            author_external_id: "alice",
            media_count: 0,
            description: "Expanded body with math $n = 1.33$ and full detail.",
            format: "MARKDOWN",
            inline_images: {},
        };

        const wrapper = mount(PostReadingColumn, {
            props: { post: questionPost, media: [], mediaTotal: 0, context: undefined, isContextError: false },
            global: { mocks: globalMocks, stubs: globalStubs, plugins: [VueQueryPlugin] },
        });
        await flushPromises();

        expect(wrapper.text()).toContain("How do rainbows form?");
        const questionMeta = wrapper.find("header div").text();
        expect(questionMeta).toBe("platforms.ZHIHU");
        expect(questionMeta).not.toContain("·");
        expect(questionMeta).not.toContain("Unknown");
        expect(wrapper.text()).toContain("Full question details.");
        expect(wrapper.text()).toContain("Clamped excerpt of the first answer.");
        expect(wrapper.text()).toContain("Second answer excerpt.");
        expect(detailCalls).toEqual([]);

        const showMoreButtons = wrapper.findAll("button").filter((btn) => btn.text().includes("post_detail.reading.show_more"));
        expect(showMoreButtons).toHaveLength(2);

        await showMoreButtons[0]!.trigger("click");
        await flushPromises();

        expect(detailCalls).toEqual([ANSWER_1_ID]);
        expect(wrapper.text()).toContain("Expanded body with math");
        expect(wrapper.findAll(".katex").length).toBeGreaterThanOrEqual(1);
        expect(wrapper.text()).toContain("post_detail.reading.show_less");
    });

    test("renders cover preview on articles and answers with reserved aspect ratio, renders nothing when absent, and loads cover original in MediaLightbox on demand", async () => {
        const PostReadingColumn = (await import("./PostReadingColumn.vue")).default;
        const MediaLightbox = (await import("./MediaLightbox.vue")).default;

        const cover: PostCover = {
            status: "COMPLETED",
            width: 1600,
            height: 900,
            previews: {
                small: { url: "https://cdn.test/cover/small.avif", width: 360, height: 203 },
                medium: { url: "https://cdn.test/cover/medium.avif", width: 720, height: 405 },
                large: { url: "https://cdn.test/cover/large.avif", width: 1440, height: 810 },
            },
        };

        const articleWithCover: Post = {
            ...makeBasePost(ARTICLE_POST_ID, "Article content", "TEXT", {}, "ARTICLE"),
            title: "Article With Cover",
            cover,
        };

        const withCoverWrapper = mount(PostReadingColumn, {
            props: { post: articleWithCover, media: [], mediaTotal: 0, context: undefined, isContextError: false },
            global: { mocks: globalMocks, stubs: globalStubs, plugins: [VueQueryPlugin] },
        });
        await flushPromises();

        const coverBtn = withCoverWrapper.find('button[aria-label="post_detail.reading.open_cover"]');
        expect(coverBtn.exists()).toBe(true);
        expect(coverBtn.attributes("style")).toContain("aspect-ratio: 1440 / 810");
        expect(coverBtn.find("img").attributes("src")).toBe("https://cdn.test/cover/large.avif");
        expect(originalUrlCalls).toHaveLength(0);

        await coverBtn.trigger("click");
        expect(withCoverWrapper.emitted("open-cover")?.[0]?.[0]).toBe(ARTICLE_POST_ID);

        const answerWithCover: Post = {
            ...makeBasePost(ANSWER_1_ID, "Answer content", "TEXT", {}, "ANSWER"),
            cover,
        };
        const answerCoverWrapper = mount(PostReadingColumn, {
            props: { post: answerWithCover, media: [], mediaTotal: 0, context: undefined, isContextError: false },
            global: { mocks: globalMocks, stubs: globalStubs, plugins: [VueQueryPlugin] },
        });
        await flushPromises();
        expect(answerCoverWrapper.find('button[aria-label="post_detail.reading.open_cover"]').exists()).toBe(true);

        const articleWithoutCover: Post = {
            ...makeBasePost(ARTICLE_POST_ID, "Article content", "TEXT", {}, "ARTICLE"),
            title: "Article Without Cover",
            cover: null,
        };

        const withoutCoverWrapper = mount(PostReadingColumn, {
            props: { post: articleWithoutCover, media: [], mediaTotal: 0, context: undefined, isContextError: false },
            global: { mocks: globalMocks, stubs: globalStubs, plugins: [VueQueryPlugin] },
        });
        await flushPromises();

        expect(withoutCoverWrapper.find('button[aria-label="post_detail.reading.open_cover"]').exists()).toBe(false);
        expect(withoutCoverWrapper.findAll("img")).toHaveLength(0);

        const lightboxWrapper = mount(MediaLightbox, {
            props: { cover: { postId: ARTICLE_POST_ID, cover, title: "Article With Cover" } },
            global: { mocks: globalMocks, stubs: LightboxStubs, plugins: [VueQueryPlugin, createPinia()] },
        });
        await flushPromises();

        expect(originalUrlCalls).toHaveLength(0);
        await lightboxWrapper.find("[data-view-original]").trigger("click");
        await flushPromises();
        expect(originalUrlCalls).toEqual([`/post/${ARTICLE_POST_ID}/cover/original-url`]);
        expect(lightboxWrapper.find("[data-viewer]").attributes("data-url")).toBe("https://cdn.test/cover/original.png");

        // An inline image whose eid happens to be "__cover__" must not share the cover's cache key or endpoint.
        originalUrlCalls.length = 0;
        await lightboxWrapper.setProps({
            cover: undefined,
            inline: {
                postId: ARTICLE_POST_ID,
                eid: "__cover__",
                items: [{ eid: "__cover__", alt: "Inline cover-named", image: makeInlineImage() }],
            },
        });
        await flushPromises();
        expect(originalUrlCalls).toHaveLength(0);
        expect(lightboxWrapper.find("[data-viewer]").attributes("data-url")).toBe("");
        await lightboxWrapper.find("[data-view-original]").trigger("click");
        await flushPromises();
        expect(originalUrlCalls).toEqual([`/post/${ARTICLE_POST_ID}/inline-image/__cover__/original-url`]);
        expect(lightboxWrapper.find("[data-viewer]").attributes("data-url")).toBe("https://cdn.test/inline/original.png");
    });
});
