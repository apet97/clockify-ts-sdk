/**
 * `ws.plan` and `ws.apply` search for records matching each create before it is sent. Wrap a test
 * transport that knows only its own records so those searches find nothing.
 */
function isCreateSearch(request: Request): boolean {
    const url = new URL(request.url);
    if (request.method !== "GET") return false;
    if (/\/workspaces\/[^/]+\/(?:projects|clients|tags|projects\/[^/]+\/tasks)$/u.test(url.pathname)) return url.searchParams.has("name");
    return /\/workspaces\/[^/]+\/user\/[^/]+\/time-entries$/u.test(url.pathname) && url.searchParams.has("start");
}

export function noMatchingRecords(fetch: typeof globalThis.fetch): typeof globalThis.fetch {
    return async (input, init) => {
        const request = new Request(input, init);
        return isCreateSearch(request) ? Response.json([]) : fetch(request);
    };
}
