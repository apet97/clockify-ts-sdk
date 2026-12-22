import { describe, expect, it } from "vitest";

import { storedName } from "../internal/name-key.js";
import { matchOperation } from "../operations.js";
import { validateWebhookUrl } from "../webhook-url.js";

const LONG = 100_000;

/** The same texts in each run: up to 12 characters of the alphabet. */
function shortTexts(alphabet: readonly string[], count = 500): string[] {
    let seed = 7;
    const next = (limit: number) => (seed = (seed * 48_271) % 2_147_483_647) % limit;
    return Array.from({ length: count }, () => Array.from({ length: next(13) }, () => alphabet[next(alphabet.length)]).join(""));
}

function milliseconds(run: () => unknown): number {
    const start = performance.now();
    run();
    return performance.now() - start;
}

// A regular expression such as / +$/ tries each character of a run again when the run is not at the end.
describe("a long run before the end of a text takes linear time", () => {
    it("in a name, and short names are stored as before", () => {
        expect(milliseconds(() => storedName(`a${"\u00a0".repeat(LONG)}b`))).toBeLessThan(500);

        const before = (name: string) =>
            name.replace(/[^\S\u00a0\u2007\u202f\ufeff]+/gu, " ").replace(/\u00a0/gu, " ").replace(/^ +| +$/gu, "");
        const names = shortTexts([" ", "\u00a0", "\u202f", "\u2007", "\ufeff", "\t", "\n", "a", "é"]);
        expect(names.map(storedName)).toEqual(names.map(before));
        expect(storedName(" \u202fa\u2007\ufeff ")).toBe("\u202fa\u2007\ufeff");
    });

    it("in the path of a raw request, and short paths find the same operation", () => {
        matchOperation("GET", "/workspaces/w/tags");
        expect(milliseconds(() => matchOperation("GET", `/workspaces${"/".repeat(LONG)}a`))).toBeLessThan(500);

        const paths = shortTexts(["/", "/", "/workspaces", "/w", "/tags"]);
        expect(paths.map((path) => matchOperation("GET", path))).toEqual(paths.map((path) => matchOperation("GET", path.replace(/\/+$/, ""))));
        expect(matchOperation("GET", "/workspaces/w/tags///")?.operation.name).toBe("tags.list");
    });

    it("in the host of a webhook address, and dots at the end still hide no internal host", () => {
        expect(milliseconds(() => validateWebhookUrl(`https://a${".".repeat(LONG)}b.com/hook`))).toBeLessThan(500);
        expect(validateWebhookUrl("https://localhost.../hook").ok).toBe(false);
        expect(validateWebhookUrl("https://example.com./hook").ok).toBe(true);
    });
});
