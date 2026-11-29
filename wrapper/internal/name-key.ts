/**
 * Comparison key for entity names: NFC-normalized, every Unicode whitespace
 * codepoint read as a plain space (Clockify stores U+00A0 as U+0020), trimmed,
 * case-folded. Without the first two steps a re-run with the same NBSP/NFD
 * input misses the stored record and an ensure* creates a duplicate.
 *
 * Internal: shared by `matchByName` (resolve.ts) and the `ensure*`
 * single-flight keys (ensure.ts, scoped-client.ts) so name matching and flight
 * coalescing can never disagree. Not part of the public API.
 */
export function nameKey(value: string): string {
    return value.normalize("NFC").replace(/\s/gu, " ").trim().toLowerCase();
}
