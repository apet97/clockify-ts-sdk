import { defineConfig } from "vitest/config";

export default defineConfig({
    test: {
        environment: "node",
        globals: false,
        include: ["tests/**/*.test.ts"],
        testTimeout: 30_000,
        hookTimeout: 30_000,
        // Type tests live in tests/types/*.test-d.ts. This runtime `vitest
        // run` invocation skips them (enabled: false, vitest's own
        // default) because a single process cannot mix runtime and
        // typecheck.only modes; `npm test` chains a SECOND, separate
        // `vitest --typecheck.only --run` invocation right after this one
        // so `npm test -w clockify-sdk-ts-115` -- already reached by
        // scripts/lib/verify-plan.mjs's PACKAGE_BUILD_COMMANDS in every
        // fast/full/live/release verify phase -- proves both.
        typecheck: {
            enabled: false,
            tsconfig: "./tsconfig.json",
            include: ["tests/types/**/*.test-d.ts"],
        },
        coverage: {
            provider: "v8",
            reporter: ["text-summary", "json-summary"],
            reportsDirectory: "./coverage",
            // Non-recursive "*.ts" alone silently left internal/** (the
            // auth-boundary and routing modules) out of the denominator, so
            // a regression there moved no number (TST-1). Keep both patterns.
            include: ["*.ts", "internal/**/*.ts"],
            exclude: [
                "src/**",
                "scripts/**",
                "tests/**",
                "dist/**",
                "*.config.*",
                "webhook-events.ts",
            ],
            thresholds: {
                lines: 92,
                functions: 85,
                branches: 83,
                statements: 90,
            },
        },
    },
});
