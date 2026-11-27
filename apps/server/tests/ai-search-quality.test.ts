import { afterEach, describe, expect, it, spyOn } from "bun:test";
import * as dns from "node:dns/promises";
import { isSupportedLanguage, languageName, normalizeImageAiMetadata } from "@/features/ai/image-metadata";
import { parseModelCapabilities, supportsAiBindingRole } from "@/features/ai/model-schema";
import { adapterSupportsModel } from "@/features/ai/provider-templates";
import { canReuseDescription } from "@/features/ai/describe-pipeline";
import { buildSearchContent } from "@/features/ai/search-document";
import { HybridSearchService, splitSearchTerms } from "@/features/ai/search";
import { escapeLikePattern } from "@/lib/utils/like";
import { CohereRerankProvider } from "@/features/ai/providers/cohere-rerank";
import type { ResolvedModelConfig } from "@/features/ai/types";

const originalFetch = globalThis.fetch;
let lookupSpy: ReturnType<typeof spyOn> | undefined;
afterEach(() => {
    globalThis.fetch = originalFetch;
    lookupSpy?.mockRestore();
    lookupSpy = undefined;
});

const rerankConfig: ResolvedModelConfig = {
    providerId: "p",
    limits: { maxConcurrency: 4, requestsPerMinute: null },
    providerName: "vLLM",
    adapter: "openai-compatible",
    baseUrl: "http://rerank.test/v1/",
    apiKey: "",
    modelName: "Qwen/Qwen3-Reranker-0.6B",
    category: "rerank",
    capabilities: { maxInputTokens: 30 },
};

describe("rerank models", () => {
    it("are a model category served only by OpenAI-compatible connections", () => {
        const capabilities = parseModelCapabilities("rerank", { maxInputTokens: 8192 });
        expect(capabilities).toEqual({ maxInputTokens: 8192 });
        expect(supportsAiBindingRole("rerank", capabilities!)).toBe(true);
        expect(supportsAiBindingRole("textEmbedding", capabilities!)).toBe(false);
        expect(adapterSupportsModel("openai-compatible", "rerank", capabilities!)).toBe(true);
        expect(adapterSupportsModel("gemini", "rerank", capabilities!)).toBe(false);
        expect(parseModelCapabilities("rerank", {})).toBeNull();
    });

    it("call the Cohere-style /rerank endpoint and return scores in input order", async () => {
        let body: any;
        lookupSpy = spyOn(dns, "lookup").mockResolvedValue([{ address: "93.184.216.34", family: 4 }] as never);
        globalThis.fetch = (async (input: Request | string | URL, init?: RequestInit) => {
            const request = input instanceof Request ? input : new Request(String(input), init);
            expect(request.url).toBe("http://rerank.test/v1/rerank");
            body = await request.json();
            return new Response(
                JSON.stringify({
                    results: [
                        { index: 1, relevance_score: 0.9 },
                        { index: 0, relevance_score: 0.2 },
                    ],
                }),
                { status: 200, headers: { "content-type": "application/json" } },
            );
        }) as unknown as typeof fetch;

        const scores = await new CohereRerankProvider(rerankConfig).rerank("cat", ["a car", "a cat", "x".repeat(500)]);

        expect(body.query).toBe("cat");
        expect(body.top_n).toBe(3);
        // Documents are cut to the pair budget (90% of maxInputTokens).
        expect(body.documents[2].length).toBeLessThan(500);
        expect(scores).toEqual([0.2, 0.9, Number.NEGATIVE_INFINITY]);
    });
});

describe("embedding search cut-offs", () => {
    it("are optional, per model, and bounded to cosine distance", () => {
        const base = { dimension: 768, maxInputTokens: 8192, multimodal: true, imageFormats: ["image/avif"] };
        expect(parseModelCapabilities("embedding", { ...base, matchDistance: { text: 0.35, image: 0.7 } })).toMatchObject({
            matchDistance: { text: 0.35, image: 0.7 },
        });
        expect(parseModelCapabilities("embedding", { ...base, matchDistance: { text: 2.5 } })).toBeNull();
    });
});

describe("description language", () => {
    it("accepts the app's locales and names them for the prompt", () => {
        expect(isSupportedLanguage("zh-Hans")).toBe(true);
        expect(isSupportedLanguage("en-US")).toBe(true);
        expect(isSupportedLanguage("not a language")).toBe(false);
        expect(languageName("zh-Hans")).toContain("Chinese");
    });
});

describe("description output bounds", () => {
    it("cuts runaway fields instead of failing the description", () => {
        const metadata = normalizeImageAiMetadata({
            caption: "x".repeat(5000),
            tags: [...Array.from({ length: 100 }, (_, index) => `tag ${index}`), "tag 0", " "],
            objects: ["cat", " cat ", "y".repeat(500)],
            colors: [],
            styles: [],
            scene: "street",
            ocrText: "z".repeat(10_000),
        });
        expect(metadata.caption).toHaveLength(1000);
        expect(metadata.tags).toHaveLength(30);
        expect(metadata.objects).toEqual(["cat", "y".repeat(80)]);
        expect(metadata.scene).toBe("street");
        expect(metadata.ocrText).toHaveLength(4000);
    });
});

describe("keyword search input", () => {
    it("matches LIKE wildcards literally", () => {
        expect(escapeLikePattern("100%_off\\")).toBe("100\\%\\_off\\\\");
        expect(escapeLikePattern("cat")).toBe("cat");
    });

    it("splits queries into distinct terms on any whitespace", () => {
        expect(splitSearchTerms("  red   car ")).toEqual(["red", "car"]);
        expect(splitSearchTerms("红色　汽车\t红色")).toEqual(["红色", "汽车"]);
        expect(splitSearchTerms("   ")).toEqual([]);
        expect(splitSearchTerms(Array.from({ length: 20 }, (_, i) => `t${i}`).join(" "))).toHaveLength(8);
    });

    it("segments Chinese and Japanese runs, keeping unknown words whole and dropping particles", () => {
        expect(splitSearchTerms("红色跑车")).toEqual(["红色", "跑车"]);
        expect(splitSearchTerms("赛博朋克2077截图")).toEqual(["赛博朋克", "2077", "截图"]);
        expect(splitSearchTerms("iPhone15红色手机壳")).toEqual(["iPhone15", "红色", "手机", "壳"]);
        expect(splitSearchTerms("東京タワーの夜景")).toEqual(["東京タワー", "夜景"]);
        expect(splitSearchTerms("の")).toEqual(["の"]);
    });

    it("leaves English and German terms whole and unifies full-width forms", () => {
        expect(splitSearchTerms("e-mail Straße")).toEqual(["e-mail", "Straße"]);
        expect(splitSearchTerms("ＩＰＨＯＮＥ１５ ｶﾀｶﾅ")).toEqual(["IPHONE15", "カタカナ"]);
        // Full-width ％ becomes % before LIKE escaping, so it still matches literally.
        expect(splitSearchTerms("100％").map(escapeLikePattern)).toEqual(["100\\%"]);
    });

    it("stores plain field values, so field names never match every document", () => {
        const content = buildSearchContent(["Sunset", "", "Sunset", null, "beach, sea", "  ", "海边日落"]);
        expect(content).toBe("Sunset\nbeach, sea\n海边日落");
        expect(content.toLowerCase()).not.toContain("title");
    });
});

describe("reciprocal rank fusion", () => {
    it("ranks from 1 and sums weighted channel scores", () => {
        const fused = HybridSearchService.reciprocalRankFusion(
            [
                [
                    { id: "a", title: "A" },
                    { id: "b", title: "B" },
                ],
                [{ id: "b", title: "B", distance: 0.2 }],
            ],
            { k: 60, weights: [1, 1] },
        );
        expect(fused.map((item) => item.mediaId)).toEqual(["b", "a"]);
        expect(fused[1]!.score).toBeCloseTo(1 / 61);
        expect(fused[0]!.score).toBeCloseTo(1 / 62 + 1 / 61);
    });
});

describe("reusing a stored description", () => {
    const target = { model: "new-model", promptVersion: "v2", language: "zh-Hans" };
    const stored = { input_hash: "h", language: "zh-Hans", is_stale: false, last_error: null };

    it("keeps a description of the same image, whichever model wrote it", () => {
        expect(canReuseDescription(stored, "h", target)).toBe(true);
    });

    it("describes again when the image changed or nothing is stored", () => {
        expect(canReuseDescription(stored, "other", target)).toBe(false);
        expect(canReuseDescription(undefined, "h", target)).toBe(false);
        expect(canReuseDescription(stored, null, target)).toBe(false);
    });

    it("describes again in another language", () => {
        expect(canReuseDescription({ ...stored, language: "en-US" }, "h", target)).toBe(false);
    });

    it("describes again once a re-description marked it stale", () => {
        expect(canReuseDescription({ ...stored, is_stale: true }, "h", target)).toBe(false);
        expect(canReuseDescription({ ...stored, last_error: "failed on another image" }, "h", target)).toBe(false);
    });
});

describe("image embeddings over the OpenAI protocol", () => {
    it("are not offered, since the embeddings API has no image input", () => {
        const multimodal = parseModelCapabilities("embedding", {
            dimension: 1024,
            maxInputTokens: 8192,
            multimodal: true,
            imageFormats: ["image/jpeg"],
        })!;
        const textOnly = parseModelCapabilities("embedding", { dimension: 1024, maxInputTokens: 8192, multimodal: false })!;
        expect(adapterSupportsModel("openai-compatible", "embedding", multimodal)).toBe(false);
        expect(adapterSupportsModel("openai-compatible", "embedding", textOnly)).toBe(true);
        expect(adapterSupportsModel("gemini", "embedding", multimodal)).toBe(true);
        // Self-hosted adapters speak only their multimodal embedding API.
        for (const adapter of ["llama-cpp", "vllm", "dashscope-native"] as const) {
            expect(adapterSupportsModel(adapter, "embedding", multimodal)).toBe(true);
            expect(adapterSupportsModel(adapter, "embedding", textOnly)).toBe(false);
        }
    });
});
