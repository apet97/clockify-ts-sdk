import { AsyncLocalStorage } from "node:async_hooks";

const requestSignal = new AsyncLocalStorage<AbortSignal | undefined>();

export function withRequestSignal<T>(extra: unknown, run: () => T): T {
    return requestSignal.run(signalFromExtra(extra), run);
}

export function currentRequestSignal(): AbortSignal | undefined {
    return requestSignal.getStore();
}

export function throwIfRequestAborted(): void {
    const signal = currentRequestSignal();
    if (signal?.aborted) throw normalizedAbortError(signal);
}

export function requestSignalFetch(dispatch: typeof fetch): typeof fetch {
    return async (input, init) => {
        const scopedSignal = currentRequestSignal();
        if (scopedSignal === undefined) return await dispatch(input, init);

        const inputSignal =
            init?.signal !== undefined
                ? (init.signal ?? undefined)
                : input instanceof Request
                  ? input.signal
                  : undefined;
        const effectiveSignal = combineSignals(scopedSignal, inputSignal);
        return await abortableDispatch(effectiveSignal, () =>
            dispatch(input, { ...init, signal: effectiveSignal }),
        );
    };
}

function signalFromExtra(extra: unknown): AbortSignal | undefined {
    if (extra === null || typeof extra !== "object") return undefined;
    if ("signal" in extra && extra.signal instanceof AbortSignal) return extra.signal;
    if (!("mcpReq" in extra) || extra.mcpReq === null || typeof extra.mcpReq !== "object") {
        return undefined;
    }
    return "signal" in extra.mcpReq && extra.mcpReq.signal instanceof AbortSignal
        ? extra.mcpReq.signal
        : undefined;
}

function combineSignals(request: AbortSignal, existing: AbortSignal | undefined): AbortSignal {
    if (existing === undefined || existing === request) return request;
    return AbortSignal.any([request, existing]);
}

function normalizedAbortError(signal: AbortSignal): DOMException {
    const reason: unknown = signal.reason;
    if (reason instanceof DOMException && reason.name === "AbortError") return reason;
    const message =
        typeof reason === "string" && reason.length > 0
            ? reason
            : reason instanceof Error && reason.message.length > 0
              ? reason.message
              : "The operation was aborted";
    const error = new DOMException(message, "AbortError");
    if (reason !== undefined) {
        Object.defineProperty(error, "cause", { value: reason, configurable: true });
    }
    return error;
}

function abortableDispatch(signal: AbortSignal, start: () => Promise<Response>): Promise<Response> {
    if (signal.aborted) return Promise.reject(normalizedAbortError(signal));
    return new Promise<Response>((resolve, reject) => {
        let state: "pending" | "settled" = "pending";
        const finish = (complete: () => void): void => {
            if (state === "settled") return;
            state = "settled";
            signal.removeEventListener("abort", onAbort);
            complete();
        };
        const onAbort = (): void => {
            finish(() => {
                reject(normalizedAbortError(signal));
            });
        };
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) {
            onAbort();
            return;
        }
        let pending: Promise<Response>;
        try {
            pending = start();
        } catch (cause) {
            finish(() => {
                reject(dispatchError(cause));
            });
            return;
        }
        pending.then(
            (response) => {
                finish(() => {
                    resolve(response);
                });
            },
            (cause: unknown) => {
                finish(() => {
                    reject(signal.aborted ? normalizedAbortError(signal) : dispatchError(cause));
                });
            },
        );
    });
}

function dispatchError(cause: unknown): Error {
    if (cause instanceof Error) return cause;
    return new Error(typeof cause === "string" ? cause : "Fetch failed", { cause });
}
