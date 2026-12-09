const ambiguousExtensions = new Set(["mp4", "m4s"]);
const imageExtensions = new Set(["apng", "avif", "gif", "heic", "heif", "jfif", "jpe", "jpeg", "jpg", "jxl", "png", "svg", "webp"]);
const videoExtensions = new Set(["avi", "flv", "m4v", "mkv", "mov", "ts", "webm", "wmv", "mp4"]);
const audioExtensions = new Set(["aac", "alac", "flac", "m4a", "mp3", "ogg", "opus", "wav", "wma"]);
const subtitleExtensions = new Set(["ass", "srt", "vtt"]);

const mimeTypesByExtension: Record<string, string> = {
    aac: "audio/aac",
    alac: "audio/mp4",
    apng: "image/apng",
    ass: "text/x-ssa",
    avi: "video/x-msvideo",
    avif: "image/avif",
    bmp: "image/bmp",
    flac: "audio/flac",
    flv: "video/x-flv",
    gif: "image/gif",
    heic: "image/heic",
    heif: "image/heif",
    jfif: "image/jpeg",
    jpe: "image/jpeg",
    jpeg: "image/jpeg",
    jpg: "image/jpeg",
    json: "application/json",
    jxl: "image/jxl",
    m4a: "audio/mp4",
    m4s: "video/iso.segment",
    m4v: "video/x-m4v",
    mkv: "video/x-matroska",
    mov: "video/quicktime",
    mp3: "audio/mpeg",
    mp4: "video/mp4",
    oga: "audio/ogg",
    ogg: "audio/ogg",
    opus: "audio/ogg",
    pdf: "application/pdf",
    png: "image/png",
    srt: "application/x-subrip",
    ssa: "text/x-ssa",
    svg: "image/svg+xml",
    tif: "image/tiff",
    tiff: "image/tiff",
    ts: "video/mp2t",
    vtt: "text/vtt",
    wav: "audio/wav",
    webm: "video/webm",
    webp: "image/webp",
    wma: "audio/x-ms-wma",
    wmv: "video/x-ms-wmv",
};

const preferredExtensionOverrides: Record<string, string> = {
    "application/mp4": "mp4",
    "audio/mp3": "mp3",
    "audio/mp4": "m4a",
    "audio/ogg": "ogg",
    "audio/webm": "webm",
    "audio/x-flac": "flac",
    "audio/x-m4a": "m4a",
    "audio/x-wav": "wav",
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
    "image/tiff": "tiff",
    "image/vvic": "vvic",
    "text/x-ssa": "ass",
    "video/x-quicktime": "mov",
};

const extensionsByMimeType: Record<string, string> = {
    ...Object.fromEntries(Object.entries(mimeTypesByExtension).map(([ext, mime]) => [mime, ext])),
    ...preferredExtensionOverrides,
};

const GENERIC_MIME_TYPES = new Set([
    "",
    "application/octet-stream",
    "binary/octet-stream",
    "application/download",
    "application/force-download",
    "application/x-msdownload",
    "application/unknown",
]);

export function normalizeMimeType(contentType: string | null | undefined): string {
    return contentType?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

export function isGenericMimeType(mimeType: string | null | undefined): boolean {
    return GENERIC_MIME_TYPES.has(normalizeMimeType(mimeType));
}

export function getExtensionByMimeType(mimeType: string | null | undefined): string | null {
    const normalized = normalizeMimeType(mimeType);
    if (isGenericMimeType(normalized) || normalized === "text/plain") return null;
    const mapped = extensionsByMimeType[normalized];
    if (mapped) return mapped;
    const subtype = normalized.split("/")[1];
    return subtype && /^[a-z0-9]{2,10}$/.test(subtype) ? subtype : null;
}

export function normalizeFileExtension(extension: string): string {
    return extension.trim().replace(/^\./, "").toLowerCase();
}

export function getFileExtension(fileName: string): string {
    const baseName = fileName.split(/[\\/]/).pop() ?? fileName;
    const dotIndex = baseName.lastIndexOf(".");
    return dotIndex > 0 && dotIndex < baseName.length - 1 ? normalizeFileExtension(baseName.slice(dotIndex + 1)) : "";
}

export function getMimeTypeByExt(extension: string): string {
    return mimeTypesByExtension[normalizeFileExtension(extension)] || "application/octet-stream";
}

/** What an uploaded file can be, judged from its name and MIME type. */
export type FileCategory = "IMAGE" | "VIDEO" | "AUDIO" | "SUBTITLE" | "PDF";

export function getFileCategories(fileName: string, mimeType = ""): FileCategory[] {
    const extension = getFileExtension(fileName);
    if (ambiguousExtensions.has(extension)) return ["VIDEO", "AUDIO"];
    if (imageExtensions.has(extension)) return ["IMAGE"];
    if (videoExtensions.has(extension)) return ["VIDEO"];
    if (audioExtensions.has(extension)) return ["AUDIO"];
    if (subtitleExtensions.has(extension)) return ["SUBTITLE"];
    if (extension === "pdf") return ["PDF"];

    const normalizedMime = mimeType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
    if (normalizedMime === "application/pdf") return ["PDF"];
    if (normalizedMime === "application/mp4" || normalizedMime.includes("iso.segment")) {
        return ["VIDEO", "AUDIO"];
    }
    if (normalizedMime.startsWith("image/")) return ["IMAGE"];
    if (normalizedMime.startsWith("video/")) return ["VIDEO"];
    if (normalizedMime.startsWith("audio/")) return ["AUDIO"];
    if (
        normalizedMime === "text/vtt" ||
        normalizedMime === "application/x-subrip" ||
        normalizedMime.includes("subtitle") ||
        normalizedMime.includes("subrip")
    ) {
        return ["SUBTITLE"];
    }
    return [];
}
