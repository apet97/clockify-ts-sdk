/** Query keys whose values are credentials (case-insensitive substring). */
const SECRET_QUERY_KEY = /token|key|secret|password|passwd|signature|sig$|auth|credential|session/i;

/** Parsing base for a relative URL. `.invalid` never resolves (RFC 2606). */
const RELATIVE_BASE = new URL("https://relative.invalid/");

/**
 * `url.full` per OTel semconv: userinfo becomes `REDACTED:REDACTED`, and the
 * values of credential-looking query parameters become `REDACTED`. A relative
 * URL (a custom transport may accept one) is redacted the same way and stays
 * relative. Unparseable input becomes `[invalid URL]`.
 */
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
    // Only the parser's spelling carries the redacted userinfo. It reads an authority
    // from `//user:pass@host/path`, `/\user@host`, or either with a tab inside.
    if (url.username) return url.href.slice(url.protocol.length);
    return raw.slice(0, raw.search(/[?#]|$/)) + url.search + url.hash;
}
