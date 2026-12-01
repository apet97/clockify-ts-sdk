import { defineConfig } from "vitest/config";

export default defineConfig({
    test: {
        include: ["tests/**/*.test.ts"],
        setupFiles: ["./tests/setup.ts"],
        testTimeout: 30_000,
        environment: "node",
        coverage: {
            provider: "v8",
            reporter: ["text-summary", "json-summary"],
            reportsDirectory: "./coverage",
            include: ["src/**/*.ts"],
            exclude: ["dist/**", "tests/**", "*.config.*"],
            thresholds: {
                lines: 90,
                functions: 87,
                branches: 80,
                statements: 88,
            },
        },
    },
});
