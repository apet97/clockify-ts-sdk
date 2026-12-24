import { PassThrough } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";

import { twinCli } from "./twin-cli.js";

afterEach(() => vi.restoreAllMocks());

/** A terminal, or a pipe, whose person has typed `keys` before the question. */
function terminal(keys: string, { stdin = true, stderr = true, meanwhile = () => {} } = {}) {
    const input = Object.assign(new PassThrough(), { isTTY: stdin, setRawMode: () => input });
    vi.spyOn(process, "stdin", "get").mockReturnValue(input as unknown as typeof process.stdin);
    const before = Object.getOwnPropertyDescriptor(process.stderr, "isTTY");
    Object.defineProperty(process.stderr, "isTTY", { value: stderr, configurable: true });
    const printed: string[] = [];
    const write = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
        printed.push(String(chunk));
        if (String(chunk).includes("[y/N]")) {
            meanwhile();
            input.write(keys);
        }
        return true;
    });
    return {
        asked: () => printed.join(""),
        close: () => {
            write.mockRestore();
            if (before) Object.defineProperty(process.stderr, "isTTY", before);
            else Reflect.deleteProperty(process.stderr, "isTTY");
        },
    };
}

async function records() {
    const world = twinCli();
    const { client, twin } = world;
    const { workspaceId } = twin;
    const { id: project } = await client.projects.create({ workspaceId, name: "Website" });
    const { id: customer } = await client.clients.create({ workspaceId, name: "Acme" });
    const { id: task } = await client.tasks.create({ workspaceId, projectId: project, name: "Design" });
    const kept = {
        projects: () => twin.state.projects.find(({ id }) => id === project),
        clients: () => twin.state.clients.find(({ id }) => id === customer),
        tasks: () => twin.state.tasks.find(({ id }) => id === task),
    };
    const args = { projects: ["projects", "delete", project], clients: ["clients", "delete", customer], tasks: ["tasks", "delete", project, task] };
    return { ...world, workspaceId, project, kept, args };
}

const questions = [
    ["projects", 'Project "Website" is active. Archive and delete it? [y/N] '],
    ["clients", 'Client "Acme" is active. Archive and delete it? [y/N] '],
    ["tasks", 'Task "Design" is active. Mark it as done and delete it? [y/N] '],
] as const;

describe.each(questions)("%s delete on a terminal", (kind, question) => {
    it.each([["n", "n\r", 1], ["only Enter", "\r", 1], ["Ctrl-D", "\u0004", 1], ["Ctrl-C", "\u0003", 130]])("changes nothing after %s", async (_name, keys, exit) => {
        const { cli, kept, args } = await records();
        const before = structuredClone(kept[kind]());
        const tty = terminal(keys);
        const { code, out } = await cli(...args[kind]);
        tty.close();
        expect(tty.asked()).toContain(question);
        expect({ code, out }).toEqual({ code: exit, out: "" });
        expect(kept[kind]()).toEqual(before);
    });

    it.each(["y\r", "YES\r"])("deletes after %j", async (keys) => {
        const { cli, kept, args } = await records();
        const tty = terminal(keys);
        const { code } = await cli(...args[kind]);
        tty.close();
        expect(tty.asked()).toContain(question);
        expect(code).toBe(0);
        expect(kept[kind]()).toBeUndefined();
    });

    it.each([
        ["--yes", ["--yes"], {}],
        ["--json", ["--json"], {}],
        ["--output ndjson", ["--output", "ndjson"], {}],
        ["standard input from a pipe", [], { stdin: false }],
        ["standard error in a file", [], { stderr: false }],
    ])("does not ask with %s", async (_name, flags, streams) => {
        const { cli, kept, args } = await records();
        const tty = terminal("n\r", streams);
        const { code } = await cli(...args[kind], ...flags);
        tty.close();
        expect(tty.asked()).not.toContain("[y/N]");
        expect(code).toBe(0);
        expect(kept[kind]()).toBeUndefined();
    });
});

it.each(["projects", "clients", "tasks"] as const)("%s delete keeps what another client changed while the question stood", async (kind) => {
    const { cli, client, kept, args } = await records();
    vi.spyOn(client[kind], "delete").mockRejectedValue(new Error("no answer"));
    const tty = terminal("y\r", { meanwhile: () => void Object.assign(kept[kind]()!, { name: "Renamed" }) });
    const { code } = await cli(...args[kind]);
    tty.close();
    expect(code).toBe(1);
    expect(kept[kind]()).toMatchObject({ name: "Renamed", ...(kind === "tasks" ? { status: "DONE" } : { archived: true }) });
});

it("projects delete does not ask about a project that is archived already", async () => {
    const { cli, client, workspaceId, project, kept, args } = await records();
    await client.projects.update({ workspaceId, projectId: project, body: { name: "Website", archived: true } });
    const tty = terminal("n\r");
    const { code } = await cli(...args.projects);
    tty.close();
    expect(tty.asked()).not.toContain("[y/N]");
    expect(code).toBe(0);
    expect(kept.projects()).toBeUndefined();
});

it("prints no control sequence from the name of the record", async () => {
    const { cli, twin, kept, args } = await records();
    Object.assign(twin.state.projects.find(({ id }) => id === kept.projects()?.id)!, { name: "Web\u001b[2Ksite" });
    const tty = terminal("n\r");
    await cli(...args.projects);
    tty.close();
    expect(tty.asked()).toContain('Project "Website" is active.');
});
