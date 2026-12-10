import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { main } from "../src/index.js";

const SKILLS = path.resolve(import.meta.dirname, "../plugin/skills");
const NAMES = ["clockify-cli", "clockify-mcp", "clockify-sdk"];
const shipped = (name: string) => readFileSync(path.join(SKILLS, name, "SKILL.md"), "utf8");
const filesOf = (root: string) =>
    readdirSync(root, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)))
        .sort();

let dir: string;
let out: string[];
let err: string[];

beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "clk115-"));
    out = [];
    err = [];
    vi.spyOn(console, "log").mockImplementation((line: unknown) => void out.push(String(line)));
    vi.spyOn(console, "error").mockImplementation((line: unknown) => void err.push(String(line)));
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
});

async function run(...args: string[]) {
    out.length = 0;
    const code = await main(["node", "clk115", "--json", "skill", ...args]);
    return { code, data: out.length > 0 ? (JSON.parse(out.join("\n")) as unknown) : undefined, err: err.join("\n") };
}

const states = (data: unknown) => (data as Array<{ name: string; state: string }>).map(({ name, state }) => [name, state]);
const installed = (name: string) => readFileSync(path.join(dir, name, "SKILL.md"), "utf8");

describe("skill", () => {
    it("list names every shipped skill with its description", async () => {
        const { data } = await run("list");
        const rows = data as Array<{ name: string; description: string }>;
        expect(rows.map(({ name }) => name)).toEqual(NAMES);
        for (const { name, description } of rows) {
            expect(shipped(name)).toContain(`name: ${name}\ndescription: ${description}\n`);
            expect(description.length).toBeGreaterThan(60);
        }
    });

    it("show prints the skill, raw or as data", async () => {
        const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
        expect(await main(["node", "clk115", "skill", "show", "clockify-cli"])).toBe(0);
        expect(write.mock.calls.map(([text]) => text)).toEqual([shipped("clockify-cli")]);
        expect((await run("show", "clockify-mcp")).data).toMatchObject({ name: "clockify-mcp", text: shipped("clockify-mcp") });
    });

    it.each([["show", "nope"], ["install", "nope"], ["install", "clockify-cli", ".."]])("refuses an unknown name: %s %s", async (...args) => {
        const { code, err: text } = await run(...args, ...(args[0] === "install" ? ["--dir", dir] : []));
        expect(code).toBe(2);
        expect(text).toContain("Provide one of: clockify-cli, clockify-mcp, clockify-sdk.");
        expect(NAMES.filter((name) => existsSync(path.join(dir, name)))).toEqual([]);
    });

    it("install copies all of them, and a second run changes nothing", async () => {
        expect(states((await run("install", "--dir", dir)).data)).toEqual(NAMES.map((name) => [name, "created"]));
        for (const name of NAMES) expect(installed(name)).toBe(shipped(name));
        expect(states((await run("install", "--dir", dir)).data)).toEqual(NAMES.map((name) => [name, "unchanged"]));
    });

    it("install copies every file of a skill, the references it links to included", async () => {
        expect(filesOf(path.join(SKILLS, "clockify-mcp")).filter((file) => file.startsWith("references")).length).toBeGreaterThan(0);
        await run("install", "--dir", dir);
        for (const name of NAMES) {
            expect(filesOf(path.join(dir, name))).toEqual(filesOf(path.join(SKILLS, name)));
            for (const file of filesOf(path.join(SKILLS, name))) {
                expect(readFileSync(path.join(dir, name, file), "utf8")).toBe(readFileSync(path.join(SKILLS, name, file), "utf8"));
            }
        }
        expect(states((await run("install", "--dir", dir)).data)).toEqual(NAMES.map((name) => [name, "unchanged"]));
    });

    it("install replaces a changed reference only with --force", async () => {
        await run("install", "clockify-mcp", "--dir", dir);
        const [reference] = filesOf(path.join(SKILLS, "clockify-mcp")).filter((file) => file.startsWith("references"));
        writeFileSync(path.join(dir, "clockify-mcp", reference!), "mine");
        const { code, err: text } = await run("install", "clockify-mcp", "--dir", dir);
        expect(code).toBe(2);
        expect(text).toContain("pass --force");
        expect(readFileSync(path.join(dir, "clockify-mcp", reference!), "utf8")).toBe("mine");
        expect(states((await run("install", "clockify-mcp", "--dir", dir, "--force")).data)).toEqual([["clockify-mcp", "replaced"]]);
        expect(readFileSync(path.join(dir, "clockify-mcp", reference!), "utf8")).toBe(readFileSync(path.join(SKILLS, "clockify-mcp", reference!), "utf8"));
    });

    it("install replaces a changed skill only with --force, and writes nothing before that", async () => {
        await run("install", "clockify-cli", "--dir", dir);
        writeFileSync(path.join(dir, "clockify-cli", "SKILL.md"), "mine");
        const { code, err: text } = await run("install", "--dir", dir);
        expect(code).toBe(2);
        expect(text).toContain("pass --force");
        expect(existsSync(path.join(dir, "clockify-sdk"))).toBe(false);
        expect(installed("clockify-cli")).toBe("mine");
        expect(states((await run("install", "--dir", dir, "--force")).data)).toEqual([
            ["clockify-cli", "replaced"],
            ["clockify-mcp", "created"],
            ["clockify-sdk", "created"],
        ]);
        expect(installed("clockify-cli")).toBe(shipped("clockify-cli"));
    });

    it.each([
        ["a skill directory that is a link", "clockify-mcp"],
        ["a SKILL.md that is a link", "clockify-mcp/SKILL.md"],
        ["a link to nothing", "clockify-sdk"],
    ])("install refuses %s, even with --force, and writes nothing", async (_label, link) => {
        const outside = path.join(dir, "outside");
        const root = path.join(dir, "skills");
        mkdirSync(path.join(root, path.dirname(link)), { recursive: true });
        if (link !== "clockify-sdk") mkdirSync(outside);
        if (link.endsWith("SKILL.md")) writeFileSync(path.join(outside, "SKILL.md"), "theirs");
        symlinkSync(link.endsWith("SKILL.md") ? path.join(outside, "SKILL.md") : outside, path.join(root, link));
        const { code, err: text } = await run("install", "--dir", root, "--force");
        expect(code).toBe(2);
        expect(text).toContain(`Nothing was written. ${path.join(root, link)} is a symbolic link`);
        expect(existsSync(path.join(root, "clockify-cli"))).toBe(false);
        expect(existsSync(outside) ? readdirSync(outside).map((name) => readFileSync(path.join(outside, name), "utf8")) : []).toEqual(
            link.endsWith("SKILL.md") ? ["theirs"] : [],
        );
    });

    it.each([
        ["a directory named SKILL.md", "clockify-sdk/SKILL.md/", "EISDIR"],
        ["a file where the skill's directory belongs", "clockify-sdk", "ENOTDIR"],
        ["a file where the target directory belongs", ".", "ENOTDIR"],
        ["a file above the target directory", "..", "ENOTDIR"],
    ])("install refuses %s, even with --force, and writes nothing", async (_label, blocked, message) => {
        const root = path.join(dir, "parent", "skills");
        const target = path.resolve(root, blocked);
        mkdirSync(blocked.endsWith("/") ? target : path.dirname(target), { recursive: true });
        if (!blocked.endsWith("/")) writeFileSync(target, "theirs");
        const { code, err: text } = await run("install", "--dir", root, "--force");
        expect(code).toBe(2);
        expect(text).toContain("Nothing was written. ");
        expect(text).toContain(message);
        expect(existsSync(path.join(root, "clockify-cli"))).toBe(false);
        if (!blocked.endsWith("/")) expect(readFileSync(target, "utf8")).toBe("theirs");
    });

    it("install follows the directory the user names, link or not", async () => {
        mkdirSync(path.join(dir, "real"));
        symlinkSync(path.join(dir, "real"), path.join(dir, "link"));
        expect((await run("install", "clockify-cli", "--dir", path.join(dir, "link"))).code).toBe(0);
        expect(readdirSync(path.join(dir, "real"))).toEqual(["clockify-cli"]);
    });

    it.each([
        ["list", [], "name, description"],
        ["show", ["clockify-cli"], "name, description, text"],
    ])("%s refuses an unknown column", async (command, args, columns) => {
        const { code, err: text } = await run(command, ...args, "--fields", "nme");
        expect(code).toBe(2);
        expect(text).toContain(`Unknown --fields nme. Provide any of: ${columns}.`);
    });

    it("install refuses an unknown column before it writes", async () => {
        const { code, err: text } = await run("install", "--dir", dir, "--fields", "name,path");
        expect(code).toBe(2);
        expect(text).toContain("Unknown --fields path. Provide any of: name, state, file.");
        expect(readdirSync(dir)).toEqual([]);
    });

    it("install --personal writes to the home directory, and not together with --dir", async () => {
        vi.stubEnv("HOME", dir);
        const { data } = await run("install", "clockify-cli", "--personal");
        expect(data).toEqual([{ name: "clockify-cli", state: "created", file: path.join(dir, ".claude/skills/clockify-cli/SKILL.md") }]);
        expect((await run("install", "--personal", "--dir", dir)).code).toBe(2);
    });
});
