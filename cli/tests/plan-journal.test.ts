import { execFile } from "node:child_process";
import {
    chmodSync, existsSync, linkSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { JournalFileError, planJournal } from "../src/plan-journal.js";

const execute = promisify(execFile);
const source = new URL("../src/plan-journal.ts", import.meta.url).href;
const pending = { revision: 1, fingerprint: "fingerprint", state: "pending" } as const;
let root: string;
let filename: string;

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "clk115-storage-"));
    filename = join(root, "journal.sqlite");
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

async function inspect(path: string) {
    const journal = planJournal(path);
    try {
        return await journal.read("item");
    } finally {
        journal.close();
    }
}

describe("durable CLI journal", () => {
    it("opens without a word on stderr, also on a Node that calls SQLite experimental", async () => {
        const program = `import { planJournal } from ${JSON.stringify(source)};
            const journal = planJournal(${JSON.stringify(filename)});
            console.log(await journal.read("item"));
            journal.close();`;
        const { stdout, stderr } = await execute(process.execPath, ["--import", "tsx", "--input-type=module", "-e", program]);
        expect(stdout).toBe("undefined\n");
        expect(stderr).toBe("");
    });

    it("does not touch the filesystem until the SDK inspects the first key", () => {
        planJournal(filename).close();
        expect(existsSync(filename)).toBe(false);
    });

    it("closes a journal that is still opening, and refuses a read after close", async () => {
        const closed = vi.spyOn(DatabaseSync.prototype, "close");
        try {
            const journal = planJournal(filename);
            const inFlight = journal.read("item").catch((error: unknown) => error);
            journal.close();
            await inFlight;
            expect(closed).toHaveBeenCalledTimes(1);
            const refused = await journal.read("item").catch((error: unknown) => error);
            expect(refused).toBeInstanceOf(JournalFileError);
            expect((refused as Error).message).toBe("The journal is closed.");
        } finally {
            closed.mockRestore();
        }
    });

    it("durably elects one sender across competing processes and preserves its claim after an abrupt exit", async () => {
        const run = () => execute(process.execPath, [
            "--import", "tsx", "--input-type=module", "--eval",
            `import { planJournal } from ${JSON.stringify(source)};
             const journal = planJournal(${JSON.stringify(filename)});
             const won = await journal.compareAndSet("item", undefined, ${JSON.stringify(pending)});
             process.exit(won ? 0 : 10);`,
        ], { env: { NODE_NO_WARNINGS: "1" } }).then(() => true, (error: unknown) => {
            if (error instanceof Error && "code" in error && error.code === 10) return false;
            throw error;
        });
        expect((await Promise.all([run(), run()])).sort()).toEqual([false, true]);
        expect(await inspect(filename)).toEqual(pending);

        const left = planJournal(filename);
        const right = planJournal(filename);
        try {
            const won = await Promise.all([left, right].map((journal) => journal.compareAndSet("item", 1, {
                ...pending, revision: 2, state: "committed", entityId: "confirmed",
            })));
            expect(won.sort()).toEqual([false, true]);
        } finally {
            left.close();
            right.close();
        }
        expect(await inspect(filename)).toEqual({ ...pending, revision: 2, state: "committed", entityId: "confirmed" });
    });

    it("declines a missing parent directory, directory path and linked files", async () => {
        await expect(inspect(join(root, "missing", "journal.sqlite"))).rejects.toBeInstanceOf(JournalFileError);
        await expect(inspect(root)).rejects.toBeInstanceOf(JournalFileError);
        const existing = join(root, "existing");
        writeFileSync(existing, "keep this data", { mode: 0o600 });
        linkSync(existing, filename);
        await expect(inspect(filename)).rejects.toBeInstanceOf(JournalFileError);
        expect(readFileSync(existing, "utf8")).toBe("keep this data");
        if (process.platform !== "win32") {
            rmSync(filename);
            symlinkSync(existing, filename);
            await expect(inspect(filename)).rejects.toBeInstanceOf(JournalFileError);
            chmodSync(existing, 0o644);
            await expect(inspect(existing)).rejects.toBeInstanceOf(JournalFileError);
            expect(readFileSync(existing, "utf8")).toBe("keep this data");
        }
    });

    it("never adds tables to an unrelated database", async () => {
        writeFileSync(filename, "", { mode: 0o600 });
        const db = new DatabaseSync(filename);
        try {
            db.exec("CREATE TABLE personal (name TEXT)");
            await expect(inspect(filename)).rejects.toBeInstanceOf(JournalFileError);
            expect(db.prepare("SELECT name FROM sqlite_schema").all()).toEqual([{ name: "personal" }]);
        } finally {
            db.close();
        }
    });

    it("reads the SDK example schema and stops on inconsistent revision metadata", async () => {
        writeFileSync(filename, "", { mode: 0o600 });
        const db = new DatabaseSync(filename);
        try {
            db.exec("CREATE TABLE IF NOT EXISTS journal (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, record TEXT NOT NULL)");
            db.prepare("INSERT INTO journal VALUES (?, ?, ?)").run("item", 1, JSON.stringify(pending));
            expect(await inspect(filename)).toEqual(pending);
            db.exec("UPDATE journal SET revision = 2");
            await expect(inspect(filename)).rejects.toThrow(/inconsistent/);
            db.exec("UPDATE journal SET record = x'0000'");
            await expect(inspect(filename)).rejects.toThrow(/cannot be read/);
        } finally {
            db.close();
        }
    });
});
