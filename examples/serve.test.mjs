import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";

const root = fileURLToPath(new URL("..", import.meta.url));

test("the CLI works with the variables that serve.mjs prints", async (t) => {
    const server = spawn(process.execPath, ["examples/serve.mjs"], {
        cwd: root,
        stdio: ["ignore", "pipe", "inherit"],
    });
    t.after(() => server.kill());
    let text = "";
    for await (const part of server.stdout)
        if ((text += part).includes("BASE_URL=") && text.endsWith("\n")) break;
    const env = {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        ...Object.fromEntries(
            [...text.matchAll(/^export (\w+)=(.+)$/gm)].map(([, name, value]) => [name, value]),
        ),
    };
    for (const command of [
        ["status"],
        ["projects", "list"],
        ["can", "projects.create"],
        ["reports", "summary", "--period", "this_week"],
        // The second start ends the first timer. It needs a twin whose clock goes on.
        ["start", "First"],
        ["start", "Second"],
        ["stop"],
    ]) {
        const { stdout } = await promisify(execFile)(
            process.execPath,
            ["cli/dist/index.js", ...command, "--json"],
            { cwd: root, env },
        );
        assert.doesNotThrow(() => JSON.parse(stdout), command.join(" "));
    }
    server.kill("SIGTERM");
    assert.deepEqual(await once(server, "exit"), [0, null]);
});

test("each documented build of a checkout generates the SDK source first", () => {
    const files = execFileSync("git", ["ls-files", "README.md", "*/README.md", "docs/*.md"], {
        cwd: root,
        encoding: "utf8",
    })
        .trim()
        .split("\n");
    const checked = [];
    for (const file of files) {
        for (const [part] of readFileSync(root + file, "utf8").matchAll(
            /```sh\n[\s\S]*?```|`[^`\n]+`/g,
        )) {
            const install = part.indexOf("npm ci"),
                build = part.search(/npm (?:run build|pack)/);
            if (install < 0 || build < install) continue;
            checked.push(file);
            assert.match(
                part.slice(install, build),
                /make sdk-codegen/,
                `${file}: a fresh clone has no wrapper/src`,
            );
        }
    }
    assert.ok(checked.length >= 8, `found ${checked.length} build instructions`);
});
