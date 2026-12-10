// The child's only way to the network. A request leaves only for the loopback fault server: the
// destination is checked before the delegate runs, and the delegate never follows a redirect.
export const LOOPBACK_HOST = "127.0.0.1";
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** The URL a fetch call would go to; throws unless its host is 127.0.0.1. */
export function loopbackUrl(input) {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== LOOPBACK_HOST) {
        throw new Error(`qualification: refusing a request to ${url.origin}; only ${LOOPBACK_HOST} is allowed`);
    }
    return url;
}

/**
 * Wraps a fetch so that nothing leaves 127.0.0.1. A call that would follow redirects goes to the
 * delegate with redirect "manual", and a redirect it answers is refused, so no hop can leave
 * loopback. A call that asks for "manual" or "error" passes through unchanged. onRefuse is told
 * about every refusal.
 */
export function loopbackFetch(delegate, onRefuse = () => {}) {
    const refuse = (error) => {
        onRefuse(error);
        throw error;
    };
    return async (input, init) => {
        let url;
        try {
            url = loopbackUrl(input);
        } catch (error) {
            refuse(error);
        }
        const mode = init?.redirect ?? (input instanceof Request ? input.redirect : "follow");
        if (mode !== "follow") return delegate(input, init);
        const response = await delegate(input, { ...init, redirect: "manual" });
        if (response.type === "opaqueredirect" || REDIRECT_STATUSES.has(response.status)) {
            await response.body?.cancel();
            refuse(new Error(`qualification: refusing to follow a redirect from ${url.origin} to ${response.headers.get("location") ?? "an unknown location"}`));
        }
        return response;
    };
}
