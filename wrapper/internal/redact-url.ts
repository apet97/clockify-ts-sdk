/** Query keys whose values are credentials (case-insensitive substring). */
const SECRET_QUERY_KEY = /token|key|secret|password|passwd|signature|sig$|auth|credential|session/i;

/**
 * `url.full` per OTel semconv: userinfo becomes `REDACTED:REDACTED`, and the
 * values of credential-looking query parameters become `REDACTED`. Unparseable
 * input is returned as-is (it never reached a socket either).
 */
export function redactUrl(raw: string): string {
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        return raw;
    }
    if (url.username || url.password) {
        url.username = "REDACTED";
        url.password = "REDACTED";
    }
    for (const key of [...url.searchParams.keys()]) {
        if (SECRET_QUERY_KEY.test(key)) url.searchParams.set(key, "REDACTED");
    }
    return url.toString();
}
