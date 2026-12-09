import { describe, expect, test } from "bun:test";
import { getExtensionByMimeType, isGenericMimeType, normalizeMimeType } from "../src/lib/utils/file";
import { getExtensionFromContentType, resolveResponseFileType } from "../src/lib/utils/media";

function ftypBytes(majorBrand: string, compatibleBrands: string[] = []): Uint8Array {
    const size = 16 + compatibleBrands.length * 4;
    const buf = new Uint8Array(size);
    new DataView(buf.buffer).setUint32(0, size);
    const enc = new TextEncoder();
    buf.set(enc.encode("ftyp"), 4);
    buf.set(enc.encode(majorBrand.padEnd(4, " ").slice(0, 4)), 8);
    compatibleBrands.forEach((brand, index) => {
        buf.set(enc.encode(brand.padEnd(4, " ").slice(0, 4)), 16 + index * 4);
    });
    return buf;
}

function streamFromChunks(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
    let index = 0;
    return new ReadableStream<Uint8Array>({
        pull(controller) {
            if (index >= chunks.length) {
                controller.close();
                return;
            }
            controller.enqueue(chunks[index++]!);
        },
    });
}

describe("MIME normalization and mapping", () => {
    test("normalizes MIME types and identifies generic binary types", () => {
        expect(normalizeMimeType(" Video/MP4 ; charset=utf-8 ")).toBe("video/mp4");
        expect(normalizeMimeType(null)).toBe("");

        expect(isGenericMimeType(null)).toBe(true);
        expect(isGenericMimeType("")).toBe(true);
        expect(isGenericMimeType("application/octet-stream")).toBe(true);
        expect(isGenericMimeType("binary/octet-stream; charset=binary")).toBe(true);
        expect(isGenericMimeType("video/mp4")).toBe(false);
    });

    test("resolves extensions from Content-Type with URL fallback for generic types", () => {
        expect(getExtensionByMimeType("video/mp4; charset=utf-8")).toBe("mp4");
        expect(getExtensionByMimeType("application/octet-stream")).toBeNull();
        expect(getExtensionByMimeType("binary/octet-stream")).toBeNull();

        expect(getExtensionFromContentType("binary/octet-stream", "https://cdn.example/video.mp4")).toBe("mp4");
        expect(getExtensionFromContentType("application/octet-stream", "http://sns-video-al.xhscdn.com/pre_post/1040g0cg")).toBe("bin");
        expect(getExtensionFromContentType("text/plain; charset=utf-8", "https://cdn.example/subs.vtt")).toBe("vtt");
    });
});

describe("resolveResponseFileType with file-type", () => {
    test("sniffs MP4 from extensionless XHS URL when response is octet-stream and preserves full stream", async () => {
        const header = ftypBytes("isom", ["isom", "iso2", "avc1", "mp41"]);
        const payload = new Uint8Array([9, 8, 7, 6]);
        const response = new Response(streamFromChunks([header.subarray(0, 8), header.subarray(8), payload]), {
            status: 200,
            headers: { "Content-Type": "application/octet-stream" },
        });

        const resolved = await resolveResponseFileType(
            response,
            "http://sns-video-al.xhscdn.com/pre_post/1040g0cg328bgdko27gkg5og8tnhk1fepjfu9220",
        );
        expect(resolved.mimeType).toBe("video/mp4");
        expect(resolved.extension).toBe("mp4");

        const fullBytes = new Uint8Array(await new Response(resolved.body).arrayBuffer());
        expect(fullBytes).toEqual(new Uint8Array([...header, ...payload]));
    });

    test("falls back to URL extension when file-type does not match text formats", async () => {
        const raw = new TextEncoder().encode("1\n00:00:00,000 --> 00:00:01,000\nHello\n");
        const response = new Response(streamFromChunks([raw]), {
            status: 200,
            headers: { "Content-Type": "binary/octet-stream" },
        });

        const resolved = await resolveResponseFileType(response, "https://cdn.example.com/captions/en.srt");
        expect(resolved.mimeType).toBe("application/x-subrip");
        expect(resolved.extension).toBe("srt");
        expect(new Uint8Array(await new Response(resolved.body).arrayBuffer())).toEqual(raw);
    });

    test("normalizes specific Content-Type without buffering stream", async () => {
        const body = streamFromChunks([new Uint8Array([1, 2, 3])]);
        const response = new Response(body, {
            status: 200,
            headers: { "Content-Type": "Video/MP4; charset=utf-8" },
        });

        const resolved = await resolveResponseFileType(response, "http://sns-video-al.xhscdn.com/pre_post/1040g0cg");
        expect(resolved.mimeType).toBe("video/mp4");
        expect(resolved.extension).toBe("mp4");
        expect(resolved.body).toBe(body);
    });
});
