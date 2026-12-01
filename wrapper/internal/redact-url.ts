const SECRET_QUERY_KEY = /token|key|secret|password|passwd|signature|sig$|auth|credential|session/i;

const RELATIVE_BASE = new URL("https://relative.invalid/");

export function redactUrl(raw: string): string {
    let url: URL;
    let relative = false;
    try {
        url = new URL(raw);
    } catch {
        relative = true;
        try {
            url = new URL(raw, RELATIVE_BASE);
        } catch {
            return "[invalid URL]";
        }
    }
    if (url.username || url.password) {
        url.username = "REDACTED";
        url.password = "REDACTED";
    }
    for (const key of [...url.searchParams.keys()]) {
        if (SECRET_QUERY_KEY.test(key)) url.searchParams.set(key, "REDACTED");
    }
    if (!relative) return url.toString();
    if (url.username) return url.href.slice(url.protocol.length);
    return raw.slice(0, raw.search(/[?#]|$/)) + url.search + url.hash;
}
