const SUBDOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function isValidSubdomainLabel(label: string): boolean {
    if (typeof label !== "string" || label.trim().length === 0) return false;
    if (label !== label.toLowerCase()) return false;
    if (label.includes(".")) return false;
    if (label.startsWith("xn--")) return false;
    if (label.startsWith("-") || label.endsWith("-")) return false;
    return SUBDOMAIN_LABEL_RE.test(label);
}
