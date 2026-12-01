import { defineConfig } from "vitest/config";

export default defineConfig({
    test: {
        environment: "node",
        globals: false,
        include: ["tests/**/*.test.ts"],
        testTimeout: 30_000,
        hookTimeout: 30_000,
        typecheck: {
            enabled: false,
            tsconfig: "./tsconfig.json",
            include: ["tests/types/**/*.test-d.ts"],
        },
        coverage: {
            provider: "v8",
            reporter: ["text-summary", "json-summary"],
            reportsDirectory: "./coverage",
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
