const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function bytes(payload: string | Uint8Array): Uint8Array {
    return typeof payload === "string" ? encoder.encode(payload) : payload;
}

export function text(payload: string | Uint8Array): string {
    return typeof payload === "string" ? payload : decoder.decode(payload);
}

export function withoutReturn(chunks: AsyncIterable<unknown>): AsyncIterable<unknown> {
    const iterator = chunks[Symbol.asyncIterator]();
    return { [Symbol.asyncIterator]: () => ({ next: () => iterator.next() }) };
}

export async function readBounded(
    chunks: AsyncIterable<unknown>,
    limit: number,
): Promise<string | undefined> {
    const decoder = new TextDecoder();
    let body = "";
    let size = 0;
    for await (const chunk of chunks) {
        if (typeof chunk !== "string" && !(chunk instanceof Uint8Array)) throw new TypeError("Invalid webhook chunk");
        const part = bytes(chunk);
        size += part.length;
        if (size > limit) return undefined;
        body += decoder.decode(part, { stream: true });
    }
    return body + decoder.decode();
}

export async function* streamChunks(
    stream: ReadableStream<Uint8Array> | null,
): AsyncGenerator<Uint8Array, void, undefined> {
    if (stream === null) return;
    const reader = stream.getReader();
    let done = false;
    try {
        while (!done) {
            const next = await reader.read();
            done = next.done;
            if (!next.done) yield next.value;
        }
    } finally {
        if (!done) void reader.cancel().catch(() => undefined);
        reader.releaseLock();
    }
}
