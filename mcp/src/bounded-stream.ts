import { DEFAULT_BODY_LIMIT } from "./http-limits.js";
import { currentRequestSignal } from "./request-cancellation.js";

export function cancelReaderWithoutWaiting<T>(
    reader: ReadableStreamDefaultReader<T>,
): void {
    try {
        void reader.cancel().catch(() => {});
    } catch {
    }
}

export function cancelStreamWithoutWaiting<T>(stream: ReadableStream<T>): void {
    try {
        void stream.cancel().catch(() => {});
    } catch {
    }
}

export function releaseReaderLock<T>(reader: ReadableStreamDefaultReader<T>): void {
    try {
        reader.releaseLock();
    } catch {
    }
}

export function decodeUtf8Strict(bytes: Uint8Array): string {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

export function readStreamChunk<T>(
    reader: ReadableStreamDefaultReader<T>,
    signal: AbortSignal,
): ReturnType<ReadableStreamDefaultReader<T>["read"]> {
    if (signal.aborted) {
        cancelReaderWithoutWaiting(reader);
        return Promise.reject(new Error("stream read aborted"));
    }
    return new Promise((resolve, reject) => {
        const onAbort = (): void => {
            cancelReaderWithoutWaiting(reader);
            reject(new Error("stream read aborted"));
        };
        signal.addEventListener("abort", onAbort, { once: true });
        void reader.read().then(resolve, reject).finally(() => {
            signal.removeEventListener("abort", onAbort);
        });
    });
}

export class BodyTooLargeError extends Error {}

/** The body of an answer, up to 1 MiB. */
export async function boundedBytes(body: ReadableStream<Uint8Array> | null | undefined): Promise<Buffer> {
    if (!body) return Buffer.alloc(0);
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    const signal = currentRequestSignal();
    let size = 0;
    try {
        for (;;) {
            const chunk = signal ? await readStreamChunk(reader, signal) : await reader.read();
            if (chunk.done) break;
            size += chunk.value.byteLength;
            if (size > DEFAULT_BODY_LIMIT) {
                cancelReaderWithoutWaiting(reader);
                throw new BodyTooLargeError(`Response exceeded ${DEFAULT_BODY_LIMIT} bytes (received ${size} bytes)`);
            }
            chunks.push(chunk.value);
        }
        return Buffer.concat(chunks, size);
    } finally {
        releaseReaderLock(reader);
    }
}
