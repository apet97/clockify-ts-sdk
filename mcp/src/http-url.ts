/** Parse one exact canonical HTTPS URL without accepting hidden URL components. */
export function requireExactHttpsUrl(value: string, label: string): URL {
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        throw new TypeError(`${label} must be an absolute HTTPS URL`);
    }
    if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        value.includes("?") ||
        value.includes("#") ||
        url.href !== value
    ) {
        throw new TypeError(
            `${label} must be one canonical HTTPS URL without credentials, query, or fragment`,
        );
    }
    return url;
}

/**
 * Validate an OAuth issuer and return it EXACTLY as configured. JWT `iss` and
 * AS metadata `issuer` are compared as exact strings, and RFC 8414 issuers are
 * commonly bare origins ("https://as.example"), which `URL.href` would
 * rewrite to "https://as.example/". Beyond that one bare-origin form, the
 * value must already be canonical.
 */
export function requireIssuerUrl(value: string, label: string): string {
    const bareOrigin = /^https:\/\/[^/?#]+$/u.test(value);
    requireExactHttpsUrl(bareOrigin ? `${value}/` : value, label);
    return value;
}
