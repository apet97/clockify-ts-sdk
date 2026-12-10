import { describe, expect, it, vi } from "vitest";

import type { CliConfig } from "../src/config.js";
import type { OutputOptions } from "../src/output.js";
import {
    followUpCommand,
    followUpSelectors,
    followUpText,
    printReceipt,
    rememberedFollowUp,
    rememberFollowUp,
    shellWord,
} from "../src/receipt.js";

describe("printReceipt", () => {
    const jsonOutput: OutputOptions = { mode: "json", color: false };
    const ndjsonOutput: OutputOptions = { mode: "ndjson", color: false };
    const tableOutput: OutputOptions = { mode: "table", color: false };

    it("prints additive machine-readable receipts with legacy top-level fields", () => {
        const spy = vi.spyOn(console, "log").mockImplementation(() => undefined);
        try {
            printReceipt(
                {
                    ok: true,
                    action: "clients.create",
                    entity: "client",
                    ids: { clientId: "client_123" },
                    changed: { created: [{ type: "client", id: "client_123", name: "Acme" }] },
                    data: { id: "client_123", name: "Acme" },
                    warnings: [],
                    next: [],
                },
                jsonOutput,
            );
            const payload = JSON.parse(spy.mock.calls[0]?.[0] as string);
            expect(payload).toMatchObject({
                ok: true,
                action: "clients.create",
                entity: "client",
                id: "client_123",
                name: "Acme",
                ids: { clientId: "client_123" },
            });
            expect(payload.changed.created[0]).toEqual({
                type: "client",
                id: "client_123",
                name: "Acme",
            });
        } finally {
            spy.mockRestore();
        }
    });

    it("prints default receipt collections in ndjson mode", () => {
        const spy = vi.spyOn(console, "log").mockImplementation(() => undefined);
        try {
            printReceipt(
                {
                    ok: true,
                    action: "tags.create",
                    entity: "tag",
                    ids: { tagId: "tag_123" },
                    data: { id: "tag_123", name: "Focus" },
                },
                ndjsonOutput,
            );
            const payload = JSON.parse(spy.mock.calls[0]?.[0] as string);
            expect(payload.changed).toEqual({});
            expect(payload.warnings).toEqual([]);
            expect(payload.next).toEqual([]);
        } finally {
            spy.mockRestore();
        }
    });

    it("keeps receipt-owned fields authoritative when API data collides", () => {
        const spy = vi.spyOn(console, "log").mockImplementation(() => undefined);
        try {
            printReceipt(
                {
                    ok: true,
                    action: "projects.create",
                    entity: "project",
                    ids: { projectId: "project_123" },
                    data: {
                        id: "project_123",
                        ok: false,
                        action: "spoofed.action",
                        entity: "spoofed",
                        ids: { projectId: "spoofed" },
                        changed: { deleted: [] },
                        warnings: ["spoofed warning"],
                        next: [{ command: "spoofed" }],
                    },
                },
                jsonOutput,
            );
            const payload = JSON.parse(spy.mock.calls[0]?.[0] as string);
            expect(payload).toMatchObject({
                id: "project_123",
                ok: true,
                action: "projects.create",
                entity: "project",
                ids: { projectId: "project_123" },
                changed: {},
                warnings: [],
                next: [],
            });
        } finally {
            spy.mockRestore();
        }
    });

    it("prints only the data object as csv", () => {
        const spy = vi.spyOn(console, "log").mockImplementation(() => undefined);
        try {
            printReceipt(
                { ok: true, action: "clients.update", entity: "client", ids: { clientId: "client_123" }, data: { id: "client_123", name: "Acme" } },
                { mode: "csv", color: false },
            );
            expect(spy.mock.calls).toEqual([["id,name"], ["client_123,Acme"]]);
        } finally {
            spy.mockRestore();
        }
    });

    it("prints only the legacy data object in table mode", () => {
        const spy = vi.spyOn(console, "log").mockImplementation(() => undefined);
        try {
            printReceipt(
                {
                    ok: true,
                    action: "clients.update",
                    entity: "client",
                    ids: { clientId: "client_123" },
                    changed: { updated: [{ type: "client", id: "client_123" }] },
                    data: { id: "client_123", name: "Acme" },
                    warnings: ["kept archived state"],
                    next: [{ command: "clockify115 clients get client_123" }],
                },
                tableOutput,
            );
            const output = spy.mock.calls[0]?.[0] as string;
            expect(output).toContain("Acme");
            expect(output).not.toContain("kept archived state");
        } finally {
            spy.mockRestore();
        }
    });
});

describe("followUpSelectors", () => {
    it.each<[string, CliConfig, string[]]>([
        ["names the default host when nothing routes the run", {}, ["--region", "global"]],
        ["names the profile and workspace before the host", { profile: "work", workspaceId: "ws-1" }, ["--profile", "work", "--workspace", "ws-1", "--region", "global"]],
        ["keeps a base url at its origin when its path is the root", { baseUrl: "https://clockify.example/" }, ["--base-url", "https://clockify.example"]],
        ["keeps the path of a base url, ahead of a region", { baseUrl: "https://clockify.example/api/v1?x=1", region: "eu" }, ["--base-url", "https://clockify.example/api/v1"]],
        ["falls back to the region when the base url does not parse", { baseUrl: "not a url", region: "eu" }, ["--region", "eu"]],
        ["falls back to the default host when the base url does not parse", { baseUrl: "" }, ["--region", "global"]],
        ["names a region alone", { region: "eu" }, ["--region", "eu"]],
        ["names a subdomain alone", { subdomain: "acme" }, ["--subdomain", "acme"]],
        ["names a region and a subdomain", { region: "eu", subdomain: "acme" }, ["--region", "eu", "--subdomain", "acme"]],
    ])("%s", (_name, config, words) => {
        expect(followUpSelectors(config)).toStrictEqual(words);
    });
});

describe("remembered follow-up selectors", () => {
    it("returns the selectors kept for a program, and none for another program or no program", () => {
        const program = {};
        const selectors = ["--profile", "work"];
        rememberFollowUp(program, selectors);
        expect(rememberedFollowUp(program)).toBe(selectors);
        expect(rememberedFollowUp({})).toBeUndefined();
        expect(rememberedFollowUp(undefined)).toBeUndefined();
    });
});

describe("shellWord", () => {
    it.each([
        ["Deploy-1_a.b/c:d@e%f+g=h,i", "Deploy-1_a.b/c:d@e%f+g=h,i"],
        ["my project", "'my project'"],
        ["ab c", "'ab c'"],
        ["a bc", "'a bc'"],
        ["it's", "'it'\"'\"'s'"],
        ["", "''"],
    ])("writes %j as %s", (value, word) => {
        expect(shellWord(value)).toBe(word);
    });
});

describe("followUpCommand", () => {
    const followUp = ["--profile", "my work"];

    it("puts the selectors of the run in front of a clk115 command, once", () => {
        expect(followUpCommand("clk115 tags list", { followUp })).toBe("clk115 --profile 'my work' tags list");
        expect(followUpCommand("clk115 --profile 'my work' tags list", { followUp })).toBe("clk115 --profile 'my work' tags list");
    });

    it("leaves a command as it is without selectors or outside clk115", () => {
        expect(followUpCommand("clk115 tags list", {})).toBe("clk115 tags list");
        expect(followUpCommand("clk115 tags list", { followUp: [] })).toBe("clk115 tags list");
        expect(followUpCommand("clockify115 tags list", { followUp })).toBe("clockify115 tags list");
    });

    it("addresses the next commands of a json receipt", () => {
        const spy = vi.spyOn(console, "log").mockImplementation(() => undefined);
        try {
            printReceipt(
                { ok: true, action: "tags.create", entity: "tag", ids: { tagId: "t-1" }, data: { id: "t-1" }, next: [{ command: "clk115 tags get t-1", reason: "read it" }] },
                { mode: "json", color: false, followUp },
            );
            const payload = JSON.parse(spy.mock.calls[0]?.[0] as string);
            expect(payload.next).toEqual([{ command: "clk115 --profile 'my work' tags get t-1", reason: "read it" }]);
        } finally {
            spy.mockRestore();
        }
    });
});

describe("followUpText", () => {
    it("puts the selectors of the run in front of every quoted clk115 command", () => {
        expect(followUpText("Run `clk115 tags list --json`, then `clk115 tags get t-1`; not `clockify115 x`.", { followUp: ["--workspace", "ws-1"] })).toBe(
            "Run `clk115 --workspace ws-1 tags list --json`, then `clk115 --workspace ws-1 tags get t-1`; not `clockify115 x`.",
        );
    });

    it("leaves a text as it is without selectors", () => {
        expect(followUpText("Run `clk115 tags list`.", {})).toBe("Run `clk115 tags list`.");
    });
});
