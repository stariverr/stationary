import { env } from "@/global/env";
import {
    S3Client,
    DeleteObjectCommand,
    HeadObjectCommand,
    CopyObjectCommand,
    NotFound,
    GetObjectCommand,
    PutObjectCommand,
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

/** Thrown by `S3.read` when the object is larger than the caller accepts. */
export class S3ObjectTooLargeError extends Error {
    constructor(
        public readonly size: number,
        public readonly maxBytes: number,
    ) {
        super(`Object is ${size} bytes, over the ${maxBytes} byte limit`);
        this.name = "S3ObjectTooLargeError";
    }
}

const s3Client = new S3Client({
    region: env.S3_REGION,
    credentials: {
        accessKeyId: env.S3_ACCESS_KEY_ID,
        secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    },
    endpoint: env.S3_ENDPOINT,
    forcePathStyle: true,
    // A checksum computed by default would sign the empty body into presigned uploads, which stores that reject.
    requestChecksumCalculation: "WHEN_REQUIRED",
});

class S3 {
    /** Access from Private Network (internal usage only) */
    /** With `downloadName`, the URL serves the object as an attachment under that file name. */
    public async getPresignedUrl(
        key: string,
        options: { bucket: string; expiresInSeconds?: number; downloadName?: string },
    ): Promise<string> {
        const command = new GetObjectCommand({
            Bucket: options.bucket,
            Key: key.startsWith("/") ? key.slice(1) : key,
            ResponseContentDisposition: options.downloadName
                ? `attachment; filename*=UTF-8''${encodeURIComponent(options.downloadName)}`
                : undefined,
        });
        return getSignedUrl(s3Client, command, {
            expiresIn: options.expiresInSeconds ?? 900,
        });
    }

    /**
     * Reads an object, or with `range` only the inclusive byte range `start-end`, through the S3 endpoint,
     * rejecting responses over `maxBytes` before downloading them.
     */
    public async read(
        key: string,
        options: { bucket: string; maxBytes: number; range?: { start: number; end: number }; signal?: AbortSignal },
    ): Promise<Uint8Array> {
        const command = new GetObjectCommand({
            Bucket: options.bucket,
            Key: key.startsWith("/") ? key.slice(1) : key,
            Range: options.range ? `bytes=${options.range.start}-${options.range.end}` : undefined,
        });
        // The signal stays attached until the body is consumed, so it also aborts the download.
        const response = await s3Client.send(command, { abortSignal: options.signal });
        const size = response.ContentLength ?? 0;
        if (size > options.maxBytes) {
            await response.Body?.transformToWebStream().cancel();
            throw new S3ObjectTooLargeError(size, options.maxBytes);
        }
        if (!response.Body) throw new Error(`Object ${key} has no body`);
        return response.Body.transformToByteArray();
    }

    public async getUploadPresignedUrl(
        key: string,
        options: { bucket: string; contentType?: string; expiresInSeconds?: number },
    ): Promise<string> {
        const command = new PutObjectCommand({
            Bucket: options.bucket,
            Key: key.startsWith("/") ? key.slice(1) : key,
            ContentType: options.contentType,
        });
        return getSignedUrl(s3Client, command, {
            expiresIn: options.expiresInSeconds ?? 900,
        });
    }

    public async delete(key: string, options: { bucket: string }): Promise<void> {
        const command = new DeleteObjectCommand({
            Bucket: options.bucket,
            Key: key.startsWith("/") ? key.slice(1) : key,
        });
        await s3Client.send(command);
    }

    public async write(
        key: string,
        data: Uint8Array | ReadableStream | Blob,
        options: {
            type: string;
            bucket: string;
            contentLength?: number;
            signal?: AbortSignal;
        },
    ): Promise<void> {
        options.signal?.throwIfAborted();
        const parallelUploadS3 = new Upload({
            client: s3Client,
            params: {
                Bucket: options.bucket,
                Key: key.startsWith("/") ? key.slice(1) : key,
                Body: data,
                ContentType: options.type,
                ContentLength: options.contentLength,
            },
            // Optional tags, etc.
            queueSize: 4, // optional concurrency
            partSize: 1024 * 1024 * 5, // optional size of each part, in bytes
            leavePartsOnError: false, // optional manually handle failed uploads
        });

        const abortUpload = () => {
            void parallelUploadS3.abort().catch(() => {});
        };
        options.signal?.addEventListener("abort", abortUpload, { once: true });

        // parallelUploadS3.on("httpUploadProgress", (progress) => {
        //     console.log(`上传进度: ${progress.loaded} / ${progress.total}`);
        // });

        try {
            options.signal?.throwIfAborted();
            await parallelUploadS3.done();
        } finally {
            options.signal?.removeEventListener("abort", abortUpload);
        }
    }

    public async copy(sourceKey: string, destinationKey: string, options: { bucket: string; signal?: AbortSignal }): Promise<void> {
        options.signal?.throwIfAborted();
        const command = new CopyObjectCommand({
            Bucket: options.bucket,
            CopySource: `${options.bucket}/${sourceKey.startsWith("/") ? sourceKey.slice(1) : sourceKey}`,
            Key: destinationKey.startsWith("/") ? destinationKey.slice(1) : destinationKey,
        });
        await s3Client.send(command, { abortSignal: options.signal });
    }

    public async stat(key: string, options: { bucket: string; signal?: AbortSignal }): Promise<{ size: number } | null> {
        options.signal?.throwIfAborted();
        const path = key.startsWith("/") ? key.slice(1) : key;
        const command = new HeadObjectCommand({
            Bucket: options.bucket,
            Key: path,
        });
        try {
            const response = await s3Client.send(command, { abortSignal: options.signal });
            return { size: response.ContentLength ?? 0 };
        } catch (error) {
            if (error instanceof NotFound || (error instanceof Error && error.name === "NotFound")) {
                return null;
            }
            throw error;
        }
    }

    public async exists(key: string, options: { bucket: string; signal?: AbortSignal }): Promise<boolean> {
        return (await this.stat(key, options)) !== null;
    }
}

export const s3 = new S3();
