/**
 * Startup-cost guard. `clk115 --version`, `--help`, and `completion` must not
 * load the generated SDK client (500+ modules), zod, or the table renderer:
 * those belong behind a dynamic `import()` inside the command that needs them.
 *
 * This walks the STATIC import graph from the entrypoint, exactly the set of
 * files Node evaluates before argv is parsed, and fails on any value import of
 * a heavy package. `import type` and dynamic `import()` are free and ignored.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const SRC = path.resolve(import.meta.dirname, "../src");

/** Packages whose load cost is paid in tens of milliseconds. */
const HEAVY = new Set([
    "clockify-sdk-ts-115",
    "clockify-sdk-ts-115/create-client",
    "clockify-sdk-ts-115/scoped-client",
    "zod",
    "cli-table3",
]);

const IMPORT = /^(?:import|export)\s+(type\s+)?([^;]*?)\s+from\s+"([^"]+)";/gm;

/** True when the statement binds at least one runtime value. */
function importsValue(typeKeyword: string | undefined, clause: string): boolean {
    if (typeKeyword !== undefined) return false;
    const named = /\{([^}]*)\}/.exec(clause);
    if (named === null) return true;
    const outsideBraces = clause.replace(named[0], "").replace(/,/g, "").trim();
    if (outsideBraces !== "") return true;
    return (named[1] ?? "")
        .split(",")
        .map((specifier) => specifier.trim())
        .filter((specifier) => specifier !== "")
        .some((specifier) => !specifier.startsWith("type "));
}

function staticGraph(entry: string): { files: Set<string>; externals: Map<string, string> } {
    const files = new Set<string>();
    const externals = new Map<string, string>();
    const visit = (file: string): void => {
        if (files.has(file)) return;
        files.add(file);
        for (const match of readFileSync(file, "utf8").matchAll(IMPORT)) {
            const [, typeKeyword, clause = "", specifier = ""] = match;
            if (!importsValue(typeKeyword, clause)) continue;
            if (specifier.startsWith(".")) {
                const target = path.resolve(path.dirname(file), specifier.replace(/\.js$/, ".ts"));
                if (existsSync(target)) visit(target);
            } else if (!externals.has(specifier)) {
                externals.set(specifier, path.relative(SRC, file));
            }
        }
    };
    visit(entry);
    return { files, externals };
}

describe("CLI startup import graph", () => {
    const graph = staticGraph(path.join(SRC, "index.ts"));

    it("reaches every command module, so the walk is not vacuous", () => {
        const reached = [...graph.files].map((file) => path.relative(SRC, file));
        expect(reached).toContain("commands/doctor.ts");
        expect(reached).toContain("commands/sharedReports.ts");
        expect(reached).toContain("output.ts");
        expect(graph.externals.has("commander")).toBe(true);
    });

    it("loads no heavy dependency before argv is parsed", () => {
        const offenders = [...graph.externals]
            .filter(([specifier]) => HEAVY.has(specifier))
            .map(([specifier, file]) => `${file} statically imports ${specifier}`);
        expect(offenders).toEqual([]);
    });

    it("keeps the zod schemas out of the static graph", () => {
        const reached = [...graph.files].map((file) => path.relative(SRC, file));
        expect(reached).not.toContain("commands/shared-report-body.ts");
    });

    it("has no command module importing the entrypoint back", () => {
        const offenders = [...graph.files].filter(
            (file) =>
                file !== path.join(SRC, "index.ts") &&
                /from\s+"(?:\.\.?\/)+index\.js"/.test(readFileSync(file, "utf8")),
        );
        expect(offenders.map((file) => path.relative(SRC, file))).toEqual([]);
    });
});
