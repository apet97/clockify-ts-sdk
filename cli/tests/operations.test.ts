import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createClockifyClient } from "clockify-sdk-ts-115";
import { operations } from "clockify-sdk-ts-115/operations";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Services } from "../src/commands/types.js";
import { main } from "../src/index.js";

interface Sent {
    method: string;
    url: string;
    body: unknown;
}

let dir: string;
let sent: Sent[];
let answer: (request: Sent) => Response;
let out: string[];
let err: string[];

beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "clk115-"));
    sent = [];
    out = [];
    err = [];
    answer = () => Response.json({ id: "new-1", name: "focus" });
    vi.spyOn(console, "log").mockImplementation((line: unknown) => void out.push(String(line)));
    vi.spyOn(console, "error").mockImplementation((line: unknown) => void err.push(String(line)));
});

afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
});

const services: Services = {
    loadConfig: () => ({ workspaceId: "w" }),
    buildClient: () =>
        createClockifyClient({
            apiKey: "k",
            maxRetries: 0,
            fetch: async (input, init) => {
                const request = new Request(input, init);
                const multipart = request.headers.get("content-type")?.startsWith("multipart/") === true;
                const text = multipart ? "" : await request.text();
                const record = {
                    method: request.method,
                    url: request.url,
                    body: multipart ? Object.fromEntries(await request.formData()) : text === "" ? undefined : JSON.parse(text),
                };
                sent.push(record);
                return answer(record);
            },
        }),
};

async function run(...args: string[]) {
    const code = await main(["node", "clk115", ...args], services);
    return { code, out: out.join("\n"), err: err.join("\n") };
}

const file = (name: string, text: string) => {
    const target = path.join(dir, name);
    writeFileSync(target, text);
    return target;
};

describe("operations list", () => {
    it("lists every operation as data", async () => {
        const { out: text } = await run("--json", "operations", "list", "--all");
        const rows = JSON.parse(text) as Array<{ name: string; tool: string }>;
        expect(rows.map(({ name }) => name)).toEqual([...operations().keys()]);
        expect(rows.every(({ tool }) => tool.startsWith("clockify_"))).toBe(true);
    });

    it("searches by intent and filters by effect and tag", async () => {
        await run("--output", "ndjson", "operations", "list", "archive", "a", "client", "--effect", "business_write", "--tag", "clients", "--limit", "1");
        expect(out.map((line) => (JSON.parse(line) as { name: string }).name)).toEqual(["clients.update"]);
    });

    it("limits the table and names the command that covers an operation", async () => {
        const { out: text } = await run("operations", "list", "delete", "a", "tag", "--limit", "1");
        expect(text).toContain("tags delete");
        expect(text.split("\n").filter((line) => line.includes("│"))).toHaveLength(2);
    });
});

describe("operations show", () => {
    it.each(["tags.create", "postWorkspacesWorkspaceIdTags", "clockify_api_tags_create"])("accepts %s", async (reference) => {
        const { out: text } = await run("--json", "operations", "show", reference);
        expect(JSON.parse(text)).toMatchObject({ name: "tags.create", input: { required: ["body"] } });
    });

    it("prints the input schema as JSON under the table", async () => {
        const { out: text } = await run("operations", "show", "tags.create");
        expect(text).toContain("│ operationId");
        expect(text).toContain('"required": [');
    });

    it("suggests operations for an unknown name and exits 2", async () => {
        const { code, err: text } = await run("--json", "operations", "show", "tags.add");
        expect(code).toBe(2);
        expect(JSON.parse(text)).toMatchObject({ code: "invalid_request" });
        expect(text).toContain("tags.create");
    });

    it("points at the list when nothing is close", async () => {
        const { err: text } = await run("operations", "show", "zzz");
        expect(text).toContain("Run `clk115 operations list`");
    });
});

describe("operations call", () => {
    it("coerces parameters by their schema and prints the answer of a read", async () => {
        answer = () => Response.json([{ id: "t" }]);
        const { code, out: text } = await run("operations", "call", "tags.list", "-q", "archived=false", "-q", "page=2");
        expect({ code, data: JSON.parse(text) as unknown }).toEqual({ code: 0, data: [{ id: "t" }] });
        expect(sent).toEqual([
            { method: "GET", url: "https://api.clockify.me/api/v1/workspaces/w/tags?archived=false&page=2", body: undefined },
        ]);
    });

    it("sends a write once and prints a receipt", async () => {
        const body = file("tag.json", '{"name":"focus"}');
        const { code, out: text } = await run("--json", "operations", "call", "tags.create", "--body", `@${body}`);
        expect(code).toBe(0);
        expect(JSON.parse(text)).toEqual({
            id: "new-1",
            name: "focus",
            ok: true,
            action: "tags.create",
            entity: "tags",
            ids: { id: "new-1" },
            changed: {},
            warnings: [],
            next: [],
        });
        expect(sent).toEqual([
            { method: "POST", url: "https://api.clockify.me/api/v1/workspaces/w/tags", body: { name: "focus" } },
        ]);
    });

    it("keeps the path ids in the receipt of an answer without a body", async () => {
        answer = () => new Response(null, { status: 204 });
        const { out: text } = await run("--json", "operations", "call", "webhooks.delete", "-p", "webhookId=hook");
        expect(JSON.parse(text)).toMatchObject({ ok: true, action: "webhooks.delete", ids: { webhookId: "hook" } });
    });

    it.each([
        ["a missing body", ["tags.create"], "body.name is missing"],
        ["an unknown parameter", ["tags.list", "-q", "colour=red"], "query.colour is not a field of this operation"],
        ["a value of the wrong type", ["tags.list", "-q", "page=two"], "query.page"],
        ["a boolean that is neither", ["tags.list", "-q", "archived=maybe"], "query.archived"],
        ["a missing path parameter", ["tags.delete"], "path.tagId is missing"],
        ["a malformed pair", ["tags.list", "-q", "archived"], "--query expected key=value"],
        ["a body that is not JSON", ["tags.create", "--body", "{"], "--body is not valid JSON"],
        ["an unreadable body", ["tags.create", "--body", "@/no/such/file"], "could not be read"],
        ["a file nobody takes", ["tags.create", "--body", '{"name":"x"}', "--file", "x"], "takes no file"],
        ["an unreadable file", ["files.uploadImage", "--file", "/no/such/file"], "could not be read"],
    ])("refuses %s before sending anything", async (_label, args, message) => {
        const { code, err: text } = await run("--json", "operations", "call", ...args);
        expect(code).toBe(2);
        expect(text).toContain(message);
        expect(sent).toEqual([]);
    });

    it("prints the request of a dry run and needs no credentials", async () => {
        const buildClient = vi.fn<Services["buildClient"]>();
        const code = await main(
            ["node", "clk115", "--json", "operations", "call", "tags.delete", "-p", "tagId=a/b", "--dry-run"],
            { ...services, buildClient },
        );
        expect({ code, printed: JSON.parse(out.join("\n")) as unknown }).toEqual({
            code: 0,
            printed: {
                ok: true,
                dryRun: true,
                operation: "tags.delete",
                effect: "destructive",
                method: "DELETE",
                path: "/workspaces/w/tags/a%2Fb",
            },
        });
        expect(buildClient).not.toHaveBeenCalled();
    });

    it("uploads a file and describes it in a dry run", async () => {
        const receipt = file("receipt.txt", "twelve bytes");
        const body = JSON.stringify({ amount: 1, categoryId: "c", date: "2026-01-01T00:00:00Z", userId: "u" });
        await run("--json", "operations", "call", "expenses.create", "--body", body, "--file", receipt, "--dry-run");
        expect(JSON.parse(out.join("\n"))).toMatchObject({ body: { amount: 1, file: "<12 bytes>" } });
        out.length = 0;
        const { code } = await run("--json", "operations", "call", "expenses.create", "--body", body, "--file", receipt);
        expect(code).toBe(0);
        const uploaded = (sent[0]!.body as { file: File }).file;
        expect([uploaded.name, await uploaded.text()]).toEqual(["receipt.txt", "twelve bytes"]);
    });

    it.each([
        [403, "before_dispatch", "dispatched_rejected", true],
        [500, "before_dispatch", "dispatched_unknown", false],
    ])("reports the stage of a write Clockify answers with %s", async (status, _before, stage, replaySafe) => {
        answer = () => Response.json({ message: "no" }, { status });
        const { code, err: text } = await run("--json", "operations", "call", "tags.create", "--body", '{"name":"x"}');
        expect(code).toBe(1);
        expect(JSON.parse(text)).toMatchObject({ stage, replaySafe, status });
        expect(sent).toHaveLength(1);
    });

    it("reports a failed read without a write stage", async () => {
        answer = () => Response.json({ message: "no" }, { status: 404 });
        const { code, err: text } = await run("--json", "operations", "call", "tags.list");
        expect(code).toBe(1);
        expect(JSON.parse(text)).not.toHaveProperty("stage");
    });

    it("writes a file answer to --output-file and never over an existing file", async () => {
        answer = () => new Response(new Uint8Array([0xff, 0xd8, 0xff]), { headers: { "content-type": "image/jpeg" } });
        const target = path.join(dir, "receipt.jpg");
        const args = ["--json", "operations", "call", "expenses.downloadReceipt", "-p", "expenseId=e", "-p", "fileId=f", "--output-file", target];
        const { code, out: text } = await run(...args);
        expect({ code, printed: JSON.parse(text) as unknown }).toEqual({ code: 0, printed: { written: target, bytes: 3 } });
        expect([...readFileSync(target)]).toEqual([0xff, 0xd8, 0xff]);
        const again = await run(...args);
        expect(again).toMatchObject({ code: 2, err: expect.stringContaining("provide a path that does not exist yet") as unknown });
        expect(readFileSync(target)).toHaveLength(3);
        expect(sent).toHaveLength(1);
    });

    it.each([
        ["is not in an existing directory", (target: string) => path.join(target, "none", "file")],
        ["is a link to a file that does not exist", (target: string) => {
            symlinkSync(path.join(target, "elsewhere"), path.join(target, "link"));
            return path.join(target, "link");
        }],
    ])("sends nothing when --output-file %s", async (_label, name) => {
        const { code } = await run("operations", "call", "tags.create", "--body", '{"name":"x"}', "--output-file", name(dir));
        expect({ code, sent, files: readdirSync(dir).filter((entry) => entry !== "link") }).toEqual({ code: 2, sent: [], files: [] });
    });

    it("leaves no file behind when the request fails", async () => {
        answer = () => Response.json({ message: "no" }, { status: 404 });
        const target = path.join(dir, "receipt.jpg");
        const { code } = await run("operations", "call", "expenses.downloadReceipt", "-p", "expenseId=e", "-p", "fileId=f", "--output-file", target);
        expect({ code, sent: sent.length, files: readdirSync(dir) }).toEqual({ code: 1, sent: 1, files: [] });
    });

    it("writes a JSON answer to --output-file too, and the receipt of a write names the file", async () => {
        const read = path.join(dir, "tags.json");
        answer = () => Response.json([{ id: "t" }]);
        expect(JSON.parse((await run("--json", "operations", "call", "tags.list", "--output-file", read)).out)).toEqual({ written: read, bytes: 26 });
        expect(readFileSync(read, "utf8")).toBe('[\n  {\n    "id": "t"\n  }\n]\n');
        out.length = 0;
        const write = path.join(dir, "tag.json");
        answer = () => Response.json({ id: "new-1" });
        const { code, out: text } = await run("--json", "operations", "call", "tags.create", "--body", '{"name":"x"}', "--output-file", write);
        expect(code).toBe(0);
        expect(JSON.parse(text)).toMatchObject({ ok: true, action: "tags.create", written: write, bytes: 20 });
        expect(JSON.parse(readFileSync(write, "utf8"))).toEqual({ id: "new-1" });
    });

    it("refuses to print a file answer into structured output, and streams it otherwise", async () => {
        answer = () => new Response(new Uint8Array([0xff, 0xd8]), { headers: { "content-type": "image/jpeg" } });
        const args = ["operations", "call", "expenses.downloadReceipt", "-p", "expenseId=e", "-p", "fileId=f"];
        const refused = await run("--json", ...args);
        expect(refused.code).toBe(2);
        expect(refused.err).toContain("--output-file");
        expect(sent).toEqual([]);
        const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
        expect((await run(...args)).code).toBe(0);
        expect(write.mock.calls.map(([bytes]) => [...(bytes as Buffer)])).toEqual([[0xff, 0xd8]]);
        vi.spyOn(process, "stdout", "get").mockReturnValue(Object.create(process.stdout, { isTTY: { value: true } }) as typeof process.stdout);
        expect((await run(...args)).code).toBe(2);
        expect(sent).toHaveLength(1);
    });

    it.each([
        ["is not text", [0xff, 0xd8]],
        ["would be JSON if it were text", [0x22, 0xff, 0x22]],
    ])("refuses a file that arrives where JSON was possible, after the call: one that %s", async (_label, bytes) => {
        answer = () => new Response(new Uint8Array(bytes), { headers: { "content-type": "application/pdf" } });
        const { code, err: text, out: printed } = await run("--json", "operations", "call", "sharedReports.view", "-p", "sharedReportId=r");
        expect({ code, printed, sent: sent.length }).toEqual({ code: 1, printed: "", sent: 1 });
        expect(text).toContain("--output-file");
    });

    it.each(["application/json", "application/octet-stream"])("prints JSON that arrives where a file was possible, as %s", async (type) => {
        answer = () => new Response('{"id":"r","totals":[]}', { headers: { "content-type": type } });
        const { code, out: text } = await run("--json", "operations", "call", "sharedReports.view", "-p", "sharedReportId=r");
        expect({ code, data: JSON.parse(text) as unknown }).toEqual({ code: 0, data: { id: "r", totals: [] } });
    });

    it.each([
        ["webhooks.get", ["-p", "webhookId=h"], { id: "h", authToken: "the-token" }],
        ["webhooks.list", [], { webhooks: [{ id: "h", authToken: "the-token" }] }],
        ["webhooks.create", ["--body", '{"name":"hook","triggerSourceType":"WORKSPACE_ID","triggerSource":[],"url":"https://example.com/","webhookEvent":"NEW_TAG"}'], { id: "h", authToken: "the-token" }],
        ["webhooks.updateToken", ["-p", "webhookId=h"], { id: "h", authToken: "the-token" }],
    ])("%s never prints the signing token", async (name, args, record) => {
        answer = () => Response.json(record);
        const { code, out: text } = await run("--json", "operations", "call", name, ...args);
        expect(code).toBe(0);
        expect(text).toContain('"h"');
        expect(text).not.toContain("the-token");
        expect(text).not.toContain("authToken");
    });

    it("keeps a field called authToken that is not a webhook's", async () => {
        answer = () => Response.json([{ id: "t", authToken: "a tag's own" }]);
        expect((await run("--json", "operations", "call", "tags.list")).out).toContain("a tag's own");
    });

    it("warns about an unknown field after a write, and fails a read", async () => {
        const write = await run("--json", "--fields", "nme", "operations", "call", "tags.create", "--body", '{"name":"x"}');
        expect({ code: write.code, data: JSON.parse(write.out) as unknown }).toEqual({ code: 0, data: { nme: null } });
        expect(write.err).toContain("Unknown --fields nme.");
        out.length = 0;
        answer = () => Response.json([{ id: "t" }]);
        expect(await run("--json", "--fields", "nme", "operations", "call", "tags.list")).toMatchObject({ code: 2, out: "" });
    });
});
