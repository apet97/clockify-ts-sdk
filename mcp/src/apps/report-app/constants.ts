export const REPORTS_APP_RESOURCE_URI = "ui://clockify115/reports-dashboard";
export const REPORTS_APP_RESOURCE_NAME = "clockify115-reports-dashboard";
export const REPORTS_APP_MIME_TYPE = "text/html;profile=mcp-app";
export const REPORTS_APP_MODEL_META_KEY = "io.github.apet97.clockify115/reports-dashboard";

export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isCurrencyCode(value: unknown): value is string {
    return typeof value === "string" && /^[A-Z]{3}$/u.test(value);
}

export const REPORTS_APP_MODEL_VERSION = 1 as const;
export const REPORTS_APP_MODEL_BYTE_LIMIT = 64 * 1024;
