export function cancelReaderWithoutWaiting<T>(
    reader: ReadableStreamDefaultReader<T>,
): void {
    try {
        void reader.cancel().catch(() => {});
    } catch {
        // Cleanup must not replace the bounded-read result.
    }
}

export function cancelStreamWithoutWaiting<T>(stream: ReadableStream<T>): void {
    try {
        void stream.cancel().catch(() => {});
    } catch {
        // Cleanup must not replace the bounded-read result.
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
