import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, storeToRefs } from "pinia";
import { h, onMounted, ref } from "vue";
import { compileScript, compileTemplate, parse } from "vue/compiler-sfc";
import type { InlineImage, Post, PostContext, PostFormat } from "@/types/post";

const APP_ROOT = resolve(import.meta.dir, "..");
const TEST_POST_ID = "11111111-1111-4111-8111-111111111111";
const PARENT_POST_ID = "22222222-2222-4222-8222-222222222222";
const THREAD_POST_ID = "33333333-3333-4333-8333-333333333333";
const TREE_POST_ID = "44444444-4444-4444-8444-444444444444";

const originalUrlCalls: string[] = [];
let nextOriginalUrlResponse: string | null = "https://cdn.test/inline/original.png";

function setupNuxtGlobals() {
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

let sfcPluginRegistered = false;
async function ensureSfcPlugin() {
    if (sfcPluginRegistered) return;
    sfcPluginRegistered = true;
    const { plugin } = await import("bun");

    plugin({
        name: "vue-sfc-loader",
        setup(build) {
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
            build.onResolve(
                { filter: /^@\/components\/(MediaInspector|MediaContextMenu|LivePhotoPlayer|MediaVideoPlayer)\.vue$/ },
                (args) => ({ path: `virtual:${args.path}`, namespace: "test-stub" }),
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
                        contents: `import { ref } from "vue";
                        export const usePostConversationQuery = () => ({
                            data: ref(undefined), isError: ref(false), isSuccess: ref(true),
                            hasNextPage: ref(false), isFetchingNextPage: ref(false), fetchNextPage: () => {}, refetch: () => {},
                        });
                        export const usePostConversationRepliesQuery = () => ({
                            data: ref(undefined), hasNextPage: ref(false), isFetchingNextPage: ref(false), fetchNextPage: () => {},
                        });
                        export async function fetchInlineImageOriginalUrl(api, postId, eid) {
                            const res = await api(\`/post/\${postId}/inline-image/\${encodeURIComponent(eid)}/original-url\`);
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

function makeBasePost(id: string, description: string, format: PostFormat, inlineImages: Record<string, InlineImage>): Post {
    return {
        id,
        library_id: "lib-1",
        eid: `eid-${id}`,
        kind: "ANSWER",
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

describe("PostBody and reading components (Vue Test Utils)", () => {
    beforeAll(async () => {
        setupNuxtGlobals();
        await ensureSfcPlugin();
    });

    beforeEach(() => {
        originalUrlCalls.length = 0;
        nextOriginalUrlResponse = "https://cdn.test/inline/original.png";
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
        await flushPromises();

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
