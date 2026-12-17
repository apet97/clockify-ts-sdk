import { configDefaults, defineConfig } from "vitest/config";

const REPORTS_APP_DOM_TESTS = [
    "tests/reports-app-ext-apps-interop.test.ts",
    "tests/reports-app-renderer.test.ts",
    "tests/reports-app-widget.test.ts",
];

export default defineConfig({
    test: {
        testTimeout: 30_000,
        projects: [
            {
                extends: true,
                test: {
                    name: "node",
                    include: ["tests/**/*.test.ts"],
                    exclude: [...configDefaults.exclude, ...REPORTS_APP_DOM_TESTS],
                    environment: "node",
                },
            },
            {
                extends: true,
                test: { name: "reports-app-dom", include: REPORTS_APP_DOM_TESTS, environment: "happy-dom" },
            },
        ],
        coverage: {
            provider: "v8",
            reporter: ["text-summary", "json-summary"],
            reportsDirectory: "./coverage",
            include: ["src/**/*.ts"],
            exclude: ["dist/**", "tests/**", "*.config.*"],
            thresholds: {
                lines: 88,
                functions: 86,
                branches: 72,
                statements: 84,
            },
        },
    },
});
