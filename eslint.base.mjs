import importPlugin, { createNodeResolver } from "eslint-plugin-import-x";
import tseslint from "typescript-eslint";

/** Request objects are built from the generated types, never asserted into them. */
export const noRequestCasts = {
    files: ["src/**/*.ts"],
    rules: {
        "no-restricted-syntax": [
            "error",
            { selector: "TSAsExpression[typeAnnotation.type='TSNeverKeyword']", message: "Do not cast to never; build the generated request type." },
            { selector: "TSAsExpression > TSTypeReference > TSQualifiedName[left.name='ClockifyApi'][right.name=/Request$/]", message: "Annotate the request instead of asserting a generated request type." },
            { selector: "TSAsExpression > TSTypeReference > Identifier[name=/Request(Body)?$|^ClockifyRequestBody$/]", message: "Annotate the request instead of asserting a request type." },
        ],
    },
};

/**
 * The ESLint flat config that wrapper, cli and mcp share. Each package's
 * eslint.config file passes only what differs: its parser project, extra
 * ignores, extra rules and extra file blocks.
 *
 * @param {{
 *   parserOptions: Record<string, unknown>,
 *   ignores?: string[],
 *   rules?: Record<string, unknown>,
 *   blocks?: object[],
 * }} options
 */
export function lintConfig({ parserOptions, ignores = [], rules = {}, blocks = [] }) {
    return [
        {
            ignores: [
                ...ignores,
                "dist/**",
                "node_modules/**",
                ".stryker-tmp/**",
                "coverage/**",
                "scripts/**",
                "eslint.config.*",
                "vitest.config.ts",
            ],
        },
        ...tseslint.configs.strictTypeChecked,
        {
            languageOptions: { parserOptions },
            plugins: {
                "import-x": importPlugin,
            },
            settings: {
                "import-x/extensions": [".ts"],
                "import-x/resolver-next": [
                    createNodeResolver({ extensions: [".ts", ".js"], extensionAlias: { ".js": [".ts", ".js"] } }),
                ],
            },
            rules: {
                "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true }],
                "@typescript-eslint/no-non-null-assertion": "off",
                "@typescript-eslint/no-unnecessary-boolean-literal-compare": "off",
                "@typescript-eslint/consistent-type-imports": ["error", { prefer: "type-imports" }],
                "@typescript-eslint/no-unused-vars": [
                    "error",
                    {
                        argsIgnorePattern: "^_",
                        varsIgnorePattern: "^_",
                        caughtErrorsIgnorePattern: "^_",
                    },
                ],
                "import-x/order": [
                    "error",
                    {
                        groups: ["builtin", "external", "internal", "parent", "sibling", "index"],
                        "newlines-between": "always",
                        alphabetize: { order: "asc", caseInsensitive: true },
                    },
                ],
                "import-x/no-cycle": "error",
                ...rules,
            },
        },
        ...blocks,
        {
            files: ["tests/**/*.ts"],
            rules: {
                "@typescript-eslint/no-deprecated": "off",
                "@typescript-eslint/no-unnecessary-condition": "off",
                "@typescript-eslint/no-invalid-void-type": "off",
                "@typescript-eslint/no-unnecessary-type-conversion": "off",
                "@typescript-eslint/no-non-null-assertion": "off",
                "@typescript-eslint/no-confusing-void-expression": "off",
                "@typescript-eslint/no-floating-promises": "off",
                "@typescript-eslint/no-unsafe-assignment": "off",
                "@typescript-eslint/no-unsafe-member-access": "off",
                "@typescript-eslint/no-unsafe-argument": "off",
                "@typescript-eslint/no-unsafe-call": "off",
                "@typescript-eslint/no-unsafe-class-instance-assignment": "off",
                "@typescript-eslint/no-unsafe-return": "off",
                "@typescript-eslint/no-unnecessary-type-assertion": "off",
                "@typescript-eslint/no-base-to-string": "off",
                "@typescript-eslint/restrict-template-expressions": "off",
                "@typescript-eslint/require-await": "off",
            },
        },
    ];
}
