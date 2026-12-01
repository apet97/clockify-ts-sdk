import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, expect, vi } from "vitest";

import type * as Credentials from "../src/credentials.js";

process.env.CLOCKIFY_HOME = path.join(tmpdir(), "clk115-tests-have-no-rc-file");

const system = vi.hoisted(() => ({ reached: 0 }));

vi.mock("../src/credentials.js", async (original) => {
    const actual = await original<typeof Credentials>();
    return {
        ...actual,
        systemCredentialStore(platform?: NodeJS.Platform) {
            if (platform !== undefined) return actual.systemCredentialStore(platform);
            system.reached += 1;
            throw new Error("A test reached the key program of this machine.");
        },
    };
});

afterEach(() => {
    const reached = system.reached;
    system.reached = 0;
    expect(reached, "a test reached the key program of this machine").toBe(0);
});
