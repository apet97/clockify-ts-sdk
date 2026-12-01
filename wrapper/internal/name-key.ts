export function nameKey(value: string): string {
    return value.normalize("NFC").replace(/\s/gu, " ").trim().toLowerCase();
}
