import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MediaType, PreviewSize } from "@/db/schema";
import { PREVIEW_PROFILES } from "@/lib/utils/preview_profiles";
import { detectFormatStrategy, renderPreview, type MediaFormatCategory } from "@/lib/utils/preview_renderer";

/**
 * Renders a preview of every format the importer accepts. The samples are generated with ImageMagick and FFmpeg and
 * served over HTTP with a presigned-style query string, as the renderer reads originals from storage.
 */
const IMAGE = ["magick", "-size", "320x240", "gradient:red-blue"];
const VIDEO = [
    "ffmpeg",
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc=size=320x240:rate=24",
    "-t",
    "1",
    "-pix_fmt",
    "yuv420p",
];

const formats: { name: string; file: string; mediaType: MediaType; category: MediaFormatCategory; command: (out: string) => string[] }[] = [
    { name: "HEIC", file: "image.heic", mediaType: MediaType.IMAGE, category: "HEIF_IMAGE", command: (out) => [...IMAGE, out] },
    { name: "JPEG", file: "image.jpg", mediaType: MediaType.IMAGE, category: "STANDARD_IMAGE", command: (out) => [...IMAGE, out] },
    { name: "PNG", file: "image.png", mediaType: MediaType.IMAGE, category: "STANDARD_IMAGE", command: (out) => [...IMAGE, out] },
    { name: "WebP", file: "image.webp", mediaType: MediaType.IMAGE, category: "STANDARD_IMAGE", command: (out) => [...IMAGE, out] },
    { name: "AVIF", file: "image.avif", mediaType: MediaType.IMAGE, category: "STANDARD_IMAGE", command: (out) => [...IMAGE, out] },
    {
        name: "MP4 (H.264)",
        file: "h264.mp4",
        mediaType: MediaType.VIDEO,
        category: "VIDEO_CONTAINER",
        command: (out) => [...VIDEO, "-c:v", "libx264", out],
    },
    {
        name: "MP4 (HEVC)",
        file: "hevc.mp4",
        mediaType: MediaType.VIDEO,
        category: "VIDEO_CONTAINER",
        command: (out) => [...VIDEO, "-c:v", "libx265", "-tag:v", "hvc1", out],
    },
    {
        name: "MP4 (AV1)",
        file: "av1.mp4",
        mediaType: MediaType.VIDEO,
        category: "VIDEO_CONTAINER",
        command: (out) => [...VIDEO, "-c:v", "libsvtav1", out],
    },
    {
        name: "MOV (H.264)",
        file: "h264.mov",
        mediaType: MediaType.VIDEO,
        category: "VIDEO_CONTAINER",
        command: (out) => [...VIDEO, "-c:v", "libx264", out],
    },
];

describe("preview rendering of every media format", () => {
    let dir = "";
    let server: ReturnType<typeof Bun.serve> | undefined;

    beforeAll(async () => {
        dir = await mkdtemp(join(tmpdir(), "preview-formats-"));
        for (const format of formats) {
            const process = Bun.spawn(format.command(join(dir, format.file)), { stdout: "ignore", stderr: "pipe" });
            if ((await process.exited) !== 0)
                throw new Error(`Generating ${format.file} failed: ${await new Response(process.stderr).text()}`);
        }
        server = Bun.serve({ port: 0, fetch: (req) => new Response(Bun.file(join(dir, new URL(req.url).pathname))) });
    });

    afterAll(async () => {
        await server?.stop(true);
        await rm(dir, { recursive: true, force: true });
    });

    test.each(formats)(
        "renders $name",
        async ({ file, mediaType, category }) => {
            const url = `http://127.0.0.1:${server!.port}/${file}?X-Amz-Signature=test&X-Amz-Expires=900`;

            expect(detectFormatStrategy(url, mediaType).category).toBe(category);
            const preview = await renderPreview(url, mediaType, PREVIEW_PROFILES[PreviewSize.MEDIUM]);
            expect(preview.buffer.length).toBeGreaterThan(0);
            expect(preview.width).toBeGreaterThan(0);
            expect(preview.height).toBeGreaterThan(0);
        },
        60_000,
    );
});
