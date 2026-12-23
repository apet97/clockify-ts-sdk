import { OperatorError } from "./operator-error.js";

export function requireExactHttpsUrl(value: string, label: string): URL {
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        throw new OperatorError(`${label} must be an absolute HTTPS URL`);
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
        throw new OperatorError(
            `${label} must be one canonical HTTPS URL without credentials, query, or fragment`,
        );
    }
    return url;
}

export function requireIssuerUrl(value: string, label: string): string {
    const bareOrigin = /^https:\/\/[^/?#]+$/u.test(value);
    requireExactHttpsUrl(bareOrigin ? `${value}/` : value, label);
    return value;
}
