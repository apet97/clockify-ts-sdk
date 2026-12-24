import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { ClockifyApiError, createClockifyClient } from "@apet97/clockify115-sdk";
import { operations } from "@apet97/clockify115-sdk/operations";
import { CLOCKIFY_WEBHOOK_EVENT_NAMES } from "@apet97/clockify115-sdk/webhook-events";
import type { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";

import { collectClassifiedLeaves } from "../src/commands/leaf-command.js";
import { buildProgram, main } from "../src/index.js";

const ROOT = path.resolve(import.meta.dirname, "../..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const json = (file: string): unknown => JSON.parse(read(file));
const listedProperties = (tool: string) =>
    (json("spec/surface/mcp-tool-schemas.json") as { tools: Array<{ name: string; inputSchema: { properties: Record<string, { description?: string }> } }> }).tools.find(({ name }) => name === tool)!.inputSchema.properties;

const SKILLS = readdirSync(path.join(ROOT, "cli/plugin/skills")).map((name) => `cli/plugin/skills/${name}/SKILL.md`);
const REFERENCES = SKILLS.flatMap((page) => {
    const directory = path.join(path.dirname(page), "references");
    return existsSync(path.join(ROOT, directory)) ? readdirSync(path.join(ROOT, directory)).map((name) => `${directory}/${name}`) : [];
});
const PAGES = [...SKILLS, ...REFERENCES, "docs/recipes.md", "docs/api-behavior.md", "llms.txt"];

const program = buildProgram();
const leaves = new Map(collectClassifiedLeaves(program).map(({ path: names, command }) => [names.join(" "), command]));
const groups = new Set([...leaves.keys()].map((name) => name.split(" ")[0]!));
const tools = new Set((json("spec/surface/mcp-tool-manifest.json") as { tools: Array<{ name: string }> }).tools.map(({ name }) => name));
const variables = new Set((json("scripts/contracts/env-contract.json") as { variables: Array<{ name: string }> }).variables.map(({ name }) => name));
const packages = new Map(
    ["wrapper", "cli", "mcp"].map((directory) => {
        const manifest = json(`${directory}/package.json`) as { name: string; exports?: Record<string, unknown>; bin?: Record<string, string> };
        return [manifest.name, manifest] as const;
    }),
);
const binaries = new Set([...packages.values()].flatMap(({ bin = {} }) => Object.keys(bin)));

function words(line: string): string[] {
    return [...line.matchAll(/'([^']*)'|"([^"]*)"|(\S+)/g)].map(([, single, double, bare]) => single ?? double ?? bare ?? "");
}

function commandLines(text: string): string[] {
    const fenced = [...text.matchAll(/```sh\n([\s\S]*?)```/g)].flatMap(([, body = ""]) => body.split("\n"));
    const inline = [...text.matchAll(/`((?:clk115|clockify115)(?: [^`]+)?)`/g)].map(([, line = ""]) => line);
    return [...fenced, ...inline]
        .map((line) => line.replace(/\s+#.*$/, "").replace(/\s+>.*$/, ""))
        .filter((line) => /(?:^|[|-] )(?:clk115|clockify115) /.test(line))
        .map((line) => line.replace(/^.*?((?:clk115|clockify115) .*)$/, "$1"));
}

function resolve(line: string): { leaf: Command; args: string[] } {
    const [, ...rest] = words(line);
    for (const length of [2, 1]) {
        const leaf = leaves.get(rest.slice(0, length).join(" "));
        if (leaf) return { leaf, args: rest.slice(length) };
    }
    throw new Error(`no such command: ${line}`);
}

const options = (command: Command) => command.options.flatMap(({ short, long }) => [short, long]);

afterEach(() => {
    vi.restoreAllMocks();
});

describe.each(PAGES)("%s", (page) => {
    const text = read(page);

    it("names commands that exist, with options that exist", () => {
        for (const line of commandLines(text)) {
            const { leaf, args } = resolve(line);
            const end = args.indexOf("--");
            const known = [...options(leaf), ...options(program), "--help"];
            for (const flag of (end === -1 ? args : args.slice(0, end)).filter((word) => /^-{1,2}[a-z]/.test(word))) {
                expect(known, line).toContain(flag);
            }
        }
    });

    it("names operations that exist", () => {
        const named = [...text.matchAll(/operations (?:show|call) (\S+?)(?:`|\s|$)/g)].map(([, name = ""]) => name);
        const rows = [...text.matchAll(/"operation":"([^"]+)"/g)].map(([, name = ""]) => name);
        for (const name of [...named, ...rows]) expect([...operations().keys()]).toContain(name);
    });

    it("names MCP tools, variables, events and binaries that exist", () => {
        for (const [name] of text.matchAll(/\bclockify_[a-z_]+[a-z]\b(?!\*|_)/g)) expect(tools).toContain(name);
        for (const [name] of text.matchAll(/\bCLOCKIFY_[A-Z_]+[A-Z]\b/g)) expect(variables).toContain(name);
        for (const [, name] of text.matchAll(/--event (\S+)|webhooks trigger (\S+)/g)) {
            if (name !== undefined) expect(CLOCKIFY_WEBHOOK_EVENT_NAMES).toContain(name);
        }
        for (const [name] of text.matchAll(/(?<![\w/-])clockify115(?:-[a-z]+)*\b/g)) expect([...binaries, "clockify115"]).toContain(name);
    });

    it("names packages and subpaths that exist", () => {
        for (const [, name = "", subpath] of text.matchAll(/(@apet97\/clockify115-(?:sdk|cli|mcp))(\/[a-z-]+)?/g)) {
            expect([...packages.keys()]).toContain(name);
            if (subpath) expect(Object.keys(packages.get(name)!.exports ?? {})).toContain(`.${subpath}`);
        }
    });

    it("links to files that exist", () => {
        for (const [, target = ""] of text.matchAll(/\]\((?:https:\/\/raw\.githubusercontent\.com\/apet97\/clockify-ts-sdk\/main\/)([^)]+)\)/g)) {
            expect(existsSync(path.join(ROOT, target)), target).toBe(true);
        }
        for (const [, target = ""] of text.matchAll(/\]\((?![a-z]+:)([^)#]+)\)/g)) {
            expect(existsSync(path.resolve(ROOT, path.dirname(page), target)), target).toBe(true);
        }
    });

    it("shows operation calls whose input is valid", async () => {
        const services = { loadConfig: () => ({ workspaceId: "w" }), buildClient: () => Promise.reject(new Error("no client")) };
        vi.spyOn(console, "log").mockImplementation(() => undefined);
        for (const line of commandLines(text)) {
            if (!line.startsWith("clk115 operations call ")) continue;
            const [, ...args] = words(line);
            const dryRun = args.includes("--dry-run") ? [] : ["--dry-run"];
            expect(await main(["node", "clk115", ...args, ...dryRun], services), line).toBe(0);
        }
    });
});

describe("commands that choose fields", () => {
    const lines = [...PAGES, "cli/README.md"].flatMap((page) => commandLines(read(page))).filter((line) => / --(?:fields|select) /.test(line));
    const entry = { id: "e", description: "d", timeInterval: { start: "2026-01-01T09:00:00Z", end: "2026-01-01T10:00:00Z", duration: "PT1H" } };
    const answer = (input: string | URL | Request) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.includes("/time-entries")) return Promise.resolve(Response.json([entry]));
        return Promise.resolve(Response.json(url.includes("/tags") ? [{ id: "t", name: "focus" }] : { id: "u" }));
    };
    const services = { loadConfig: () => ({ workspaceId: "w" }), buildClient: () => createClockifyClient({ apiKey: "k", fetch: answer }) };

    it("are found", () => {
        expect(lines.length).toBeGreaterThan(1);
    });

    it.each(lines)("%s names fields that the command prints", async (line) => {
        const printed = vi.spyOn(console, "log").mockImplementation(() => undefined);
        const warned = vi.spyOn(console, "error").mockImplementation(() => undefined);
        expect(await main(["node", "clk115", ...words(line).slice(1)], services)).toBe(0);
        expect(warned.mock.calls).toEqual([]);
        expect(printed.mock.calls.length).toBeGreaterThan(1);
    });
});

describe("the skills", () => {
    it("name update helpers that exist", async () => {
        const updates = Object.keys(await import("@apet97/clockify115-sdk/updates"));
        const named = [...read("cli/plugin/skills/clockify-sdk/SKILL.md").matchAll(/`(\w+Update)`/g)].map(([, name]) => name);
        expect(named.length).toBeGreaterThan(5);
        expect(named.sort()).toEqual(updates.filter((name) => name.endsWith("Update")).sort());
    });

    it("say where each function that they use is imported from", async () => {
        const skill = read("cli/plugin/skills/clockify-sdk/SKILL.md");
        const subpaths = Object.entries(packages.get("@apet97/clockify115-sdk")!.exports ?? {}).filter(([, target]) => typeof target === "object");
        const modules = await Promise.all(subpaths.map(async ([name]) =>
            [name.slice(1), Object.keys((await import(`@apet97/clockify115-sdk${name.slice(1)}`)) as object)] as const));
        const root = modules.find(([name]) => name === "")![1];
        const used = new Set([...skill.matchAll(/(?<![.\w])([a-z]\w+)\(|`([a-z]\w+)`/g)].map(([, called, named]) => called ?? named ?? ""));
        expect(used).toContain("createClockifyClient");
        const unplaced = [...used].filter((name) => !root.includes(name)).filter((name) => {
            const homes = modules.filter(([, names]) => names.includes(name)).map(([subpath]) => subpath);
            return homes.length > 0 && !homes.some((subpath) => new RegExp(`(?:sdk|\`)${subpath}\``).test(skill));
        });
        expect(unplaced).toEqual([]);
    });

    it("state the size of the catalog", () => {
        for (const page of PAGES) {
            for (const [, count] of read(page).matchAll(/\b(\d+) (?:public Clockify )?operations/g)) expect(Number(count)).toBe(operations().size);
        }
    });

    it("name the first words of a command only when they exist", () => {
        for (const page of SKILLS) {
            for (const [, group = ""] of read(page).matchAll(/`clk115 ([a-z-]+)/g)) expect(groups).toContain(group);
        }
    });

    it("give the review default the listed tool descriptions give", () => {
        const listed = (json("spec/surface/mcp-tool-schemas.json") as { tools: Array<{ name: string; inputSchema: { properties: Record<string, { description?: string }> } }> }).tools;
        const review = listed.find(({ name }) => name === "clockify_review_day")!.inputSchema.properties.date!.description!;
        const [, today = ""] = /[Dd]efault: (today in the account's time zone)/.exec(review) ?? [];
        expect(today).not.toBe("");
        const reference = read("cli/plugin/skills/clockify-mcp/references/time-entries.md");
        expect(reference).toContain(today);
        expect(reference).not.toMatch(/UTC day/);
    });

    it("give an invoice item example that the add-item tool sends as the item Clockify answered", async () => {
        const { invoiceItemToWire } = await import("@apet97/clockify115-sdk/money");
        const reference = read("cli/plugin/skills/clockify-mcp/references/invoices.md");
        const [, price = "", quantity = "", unitPrice = ""] = /at (\d+\.\d\d) is `quantity: (\d+(?:\.\d+)?), unitPrice: (\d+)`/.exec(reference) ?? [];
        expect(unitPrice, "an example: at <price> is `quantity: <units>, unitPrice: <minor units>`").not.toBe("");
        expect(Number(unitPrice)).toBe(Math.round(Number(price) * 100));
        const listed = listedProperties("clockify_invoices_items_add");
        expect(listed.quantity!.description).toMatch(/^Units or hours/);
        expect(listed.unitPrice!.description).toMatch(/minor units/);
        const { wire } = json("spec/evidence/fixtures/invoice-item.unitprice.json") as { wire: { quantity: number; unitPrice: number; amount: number } };
        expect(invoiceItemToWire({ quantity: Number(quantity), unitPrice: Number(unitPrice) })).toEqual({ quantity: wire.quantity, unitPrice: wire.unitPrice });
        expect(reference).toContain("`amount` = `quantity` × `unitPrice` / 100");
        expect((wire.quantity * wire.unitPrice) / 100).toBe(wire.amount);
    });

    it("name the rate tools that take major units, as their listed schemas do", () => {
        const tools = (json("spec/surface/mcp-tool-schemas.json") as { tools: Array<{ name: string }> }).tools.map(({ name }) => name);
        const major = tools.filter((name) => /rate/.test(name) && /^Rate in major units/.test(listedProperties(name).amount?.description ?? ""));
        expect(major.length).toBeGreaterThan(2);
        const admin = read("cli/plugin/skills/clockify-mcp/references/admin.md").split("\n");
        const line = admin.find((text) => text.includes("take major units")) ?? "";
        expect([...line.slice(0, line.indexOf("take major units")).matchAll(/`(clockify_\w+)`/g)].map(([, name]) => name).sort()).toEqual(major.sort());
        const membership = listedProperties("clockify_projects_memberships_update").memberships as { items: { properties: { hourlyRate: { properties: { amount: { description: string } } } } } };
        expect(membership.items.properties.hourlyRate.properties.amount.description).toMatch(/minor-unit/);
        expect(line).toMatch(/`clockify_projects_memberships_update` and rates read back are integer minor units/);
        expect(read("cli/plugin/skills/clockify-mcp/SKILL.md")).toContain("Expenses and the set-rate tools take major units.");
    });

    it("tell new time in an approved period from an edit of an approved entry, as Clockify answers them", async () => {
        const { getStableErrorCode } = await import("@apet97/clockify115-sdk/errors");
        const line = read("cli/plugin/skills/clockify-mcp/references/time-entries.md").split("\n").find((text) => text.includes("approved period")) ?? "";
        const [, status = "", code = "", name = ""] = /(\d{3}), code (\d+), `(\w+)`/.exec(line) ?? [];
        expect(name, "the refusal's status, Clockify code and error code").not.toBe("");
        expect(getStableErrorCode(new ClockifyApiError({ statusCode: Number(status), body: { code: Number(code), message: "Can't edit approved time entry." } }))).toBe(name);
        expect(line).toMatch(/^- Editing an entry in an approved period is refused, the owner included, and a Member cannot delete one .*The owner's delete was not measured/);
        expect(read("docs/api-behavior.md")).toContain("add a new entry to an approved period (201, measured)");
        expect(line).toMatch(/New time in that period is accepted \(201\)/);
        expect(read("docs/api-behavior.md")).toContain("A resubmission works only while the request is PENDING");
        expect(line).not.toContain("resubmit");
        const approved = read("cli/plugin/skills/clockify-mcp/references/approvals.md").split("\n").find((text) => text.includes("an entry in an approved week")) ?? "";
        expect(approved).toMatch(/`state: "WITHDRAWN_APPROVAL"`.*`clockify_approvals_submit`/);
        expect(approved).not.toContain("resubmit");
    });

    it.each(REFERENCES)("%s is linked from its SKILL.md, so an agent can find it", (page) => {
        const skill = read(path.join(path.dirname(page), "../SKILL.md"));
        expect(skill).toContain(`](references/${path.basename(page)})`);
    });

    it.each(SKILLS)("%s has the metadata an agent loads by", (page) => {
        const [, name, description = ""] = /^---\nname: (.+)\ndescription: (.+)\n---\n/.exec(read(page)) ?? [];
        expect(name).toBe(path.basename(path.dirname(page)));
        expect(description).toMatch(/ Use when /);
        expect(description.length).toBeLessThanOrEqual(1024);
        expect(read(page).length).toBeLessThan(6000);
    });
});

describe("docs/api-behavior.md", () => {
    const spans = [...read("docs/api-behavior.md").matchAll(/`([^`]+)`/g)].map(([, span = ""]) => span);

    it("names helpers and fields that exist", async () => {
        const subpaths = Object.keys(packages.get("@apet97/clockify115-sdk")!.exports ?? {}).filter((name) => name !== "./package.json");
        const modules: object[] = await Promise.all(subpaths.map((name) => import(`@apet97/clockify115-sdk${name.slice(1)}`)));
        const helpers = new Set(modules.flatMap((exports) => Object.keys(exports)));
        // A field exists in the corrected spec or in the SDK's published declarations (an option such as
        // `beforeResend`, an error field such as `requiredPlan`). A recorded fact (a token claim such as
        // `workspaceRole`) exists only as a key of a recording cited in the same section of the page; b634d36a
        // made the page name all three.
        const declarations = path.join(ROOT, "wrapper/dist/esm");
        const sources = [
            read("spec/corrected/clockify.corrected.openapi.yaml"),
            ...readdirSync(declarations, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".d.ts"))
                .map((file) => readFileSync(path.join(declarations, file), "utf8")),
        ];
        const camel = (span: string) => /^[a-z]+[A-Z]\w*$/.test(span);
        const missing = read("docs/api-behavior.md").split(/^(?=## )/m).flatMap((section) => {
            const cited = [...section.matchAll(/\]\(\.\.\/(spec\/evidence\/recordings\/[\w.-]+\.json)\)/g)].map(([, file = ""]) => read(file));
            return [...section.matchAll(/`([^`]+)`/g)].map(([, span = ""]) => span).filter(camel).filter((name) =>
                !helpers.has(name) && !sources.some((text) => new RegExp(`\\b${name}\\b`).test(text)) && !cited.some((text) => text.includes(`"${name}"`)));
        });
        expect(spans.filter(camel).filter((name) => helpers.has(name)).length).toBeGreaterThan(25);
        expect(missing).toEqual([]);
    });

    it("names operations that exist", () => {
        const resources = new Set([...operations().keys()].map((name) => name.split(".")[0]));
        const named = spans.filter((span) => /^\w+\.\w+$/.test(span) && resources.has(span.split(".")[0]));
        expect(named.length).toBeGreaterThan(5);
        for (const name of named) expect([...operations().keys()]).toContain(name);
    });

});

describe("the Claude plugin", () => {
    const plugin = json("cli/plugin/.claude-plugin/plugin.json") as { name: string; version: string; mcpServers: Record<string, { command: string; args: string[]; env?: object }> };
    const marketplace = json(".claude-plugin/marketplace.json") as { plugins: Array<{ name: string; source: string }> };
    const cli = json("cli/package.json") as { version: string; files: string[] };

    it("has the version of the command line and ships with it", () => {
        expect(plugin.version).toBe(cli.version);
        expect(cli.files).toContain("plugin");
    });

    it("is what the marketplace file offers", () => {
        expect(marketplace.plugins).toHaveLength(1);
        const [{ name, source }] = marketplace.plugins as [{ name: string; source: string }];
        expect(name).toBe(plugin.name);
        expect(existsSync(path.join(ROOT, source, ".claude-plugin/plugin.json"))).toBe(true);
    });

    it("is offered with what it needs: it starts a server that has to be there", () => {
        const offer = read("cli/README.md").split("\n\n").find((paragraph) => paragraph.includes("/plugin install")) ?? "";
        expect(offer).toContain("`@apet97/clockify115-mcp`");
        expect(offer).toContain("`clk115 auth login`");
    });

    it("starts the server through the keychain and holds no credential", () => {
        const [server] = Object.values(plugin.mcpServers);
        expect(server).toEqual({ command: "clk115", args: ["auth", "exec", "--", "clockify115-mcp"] });
        expect(binaries).toContain(server!.args.at(-1));
        expect(resolve([server!.command, ...server!.args].join(" ")).args.at(-1)).toBe("clockify115-mcp");
    });
});
