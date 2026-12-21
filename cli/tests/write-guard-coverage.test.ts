import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { collectClassifiedLeaves } from "../src/commands/leaf-command.js";
import { buildProgram } from "../src/index.js";

const COMMANDS = path.resolve(import.meta.dirname, "../src/commands");

/** Write commands whose every send passes the SDK's write guard (dispatchedWrite with a guard, or guardedWrite). */
const GUARDED = [
    "api", "operations call", "start", "stop", "log", "entries delete", "projects create", "projects update", "projects delete",
    "clients create", "clients update", "clients delete", "tasks create", "tasks update", "tasks delete", "tags create", "tags update",
    "tags delete", "webhooks create", "webhooks delete", "invoices create", "expenses create", "expenses update", "expenses delete",
    "timeoff balance-assignment create", "timeoff balance-assignment update", "timeoff balance-assignment delete", "timeoff submit",
    "users invite", "users update-profile", "approvals submit-with-type", "approvals submit-for-user-with-type",
];

/**
 * Write commands not yet guarded, each with its unguarded dispatchedWrite call sites (`file:call`). A command that
 * sends without dispatchedWrite lists none. Wire one in, then move it to GUARDED.
 */
const NOT_YET_GUARDED: Readonly<Record<string, readonly string[]>> = {
    // Each item goes through the SDK's own apply and plan paths, not dispatchedWrite.
    "batch": [],
    "apply": [],
    "scheduling create": ["scheduling.ts:client.scheduling.createRecurring", "scheduling.ts:client.scheduling.publish"],
    "shared-reports create": ["sharedReports.ts:client.sharedReports.create"],
    "shared-reports update": ["sharedReports.ts:client.sharedReports.update"],
    "shared-reports delete": ["sharedReports.ts:client.sharedReports.delete"],
};

/** The arguments of each `dispatchedWrite(...)` call in a source text, split at top-level commas. */
function dispatchedWrites(text: string): string[][] {
    const calls: string[][] = [];
    for (const match of text.matchAll(/\bdispatchedWrite\(/g)) {
        const args: string[] = [];
        let depth = 0, start = match.index + match[0].length;
        for (let i = start; i < text.length; i++) {
            const char = text[i]!;
            if ("([{".includes(char)) depth++;
            else if (")]}".includes(char)) {
                if (depth === 0) {
                    args.push(text.slice(start, i).trim());
                    break;
                }
                depth--;
            } else if (char === "," && depth === 0) {
                args.push(text.slice(start, i).trim());
                start = i + 1;
            }
        }
        calls.push(args.filter(Boolean));
    }
    return calls;
}

function unguardedCallSites(): string[] {
    const sites = new Set<string>();
    for (const file of readdirSync(COMMANDS).filter((name) => name.endsWith(".ts"))) {
        for (const args of dispatchedWrites(readFileSync(path.join(COMMANDS, file), "utf8"))) {
            if (args.length >= 3) continue;
            const send = args[1] ?? "";
            sites.add(`${file}:${/client\.[\w.]+(?=\()/.exec(send)?.[0] ?? send}`);
        }
    }
    return [...sites].sort();
}

describe("CLI write guard coverage", () => {
    it("classifies every write command as guarded or not yet guarded, once", () => {
        const writes = collectClassifiedLeaves(buildProgram())
            .filter(({ risk }) => risk === "write" || risk === "destructive").map(({ path: words }) => words.join(" ")).sort();
        const listed = [...GUARDED, ...Object.keys(NOT_YET_GUARDED)];
        expect(new Set(listed).size).toBe(listed.length);
        expect(listed.sort()).toEqual(writes);
    });

    it("finds an unguarded dispatchedWrite only where NOT_YET_GUARDED names it", () => {
        expect(unguardedCallSites()).toEqual([...new Set(Object.values(NOT_YET_GUARDED).flat())].sort());
    });
});
