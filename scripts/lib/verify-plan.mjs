const make = (...args) => ({ command: "make", args });
const npm = (...args) => ({ command: "npm", args });
const node = (...args) => ({ command: "node", args });

/** The only command list of `make perfect-fast` and `make perfect-full`. The performance budgets run last. */
export function commandsForPhase(phase) {
    if (phase !== "fast" && phase !== "full") throw new Error(`unsupported verify phase: ${phase}`);
    const full = [
        make("codegen-determinism"),
        make("build-determinism"),
        make("pack-smoke"),
        make("size-run"),
        make("coverage-run"),
        make("mutation-ci"),
    ];
    return [
        make("sdk-codegen"),
        {
            ...make("sdk-codegen-drift", "sdk-codegen-test", "generated-edit-check"),
            env: { CLOCKIFY_ALLOW_GENERATED_DIFF: "1" },
        },
        make("generator-comparison"),
        npm("run", "build", "-w", "@apet97/clockify115-sdk"),
        npm("run", "lint", "-w", "@apet97/clockify115-sdk"),
        npm("run", "lint", "-w", "@apet97/clockify115-cli"),
        npm("run", "lint", "-w", "@apet97/clockify115-mcp"),
        npm("run", "lint", "-w", "@apet97/clockify115-testkit"),
        npm("run", "type-check"),
        npm("test"),
        npm("run", "build"),
        make("mcp-tool-manifest-drift-run"),
        make("mcp-write-safety-run"),
        make("pack-snapshot-check"),
        node("--test", "scripts/check-npm-audit.test.mjs"),
        node("scripts/check-npm-audit.mjs"),
        ...(phase === "full" ? full : []),
        make("performance-budgets"),
    ];
}
