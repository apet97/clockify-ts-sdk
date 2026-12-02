// @ts-check
/**
 * ESLint flat config for the @apet97/clockify-mcp-115 hand-written surface
 * (src/** plus tests/**). Type-aware rules read each file in the first program
 * that holds it. tsconfig.lint.json holds the Node sources and their tests
 * without the DOM library, as the build compiles them. tsconfig.app.json holds
 * the browser files of the report app and the tests that load them. dist/,
 * node_modules/, and scripts/ are excluded.
 */
import importPlugin, { createNodeResolver } from "eslint-plugin-import-x";
import tseslint from "typescript-eslint";

export default [
    {
        ignores: [
            "dist/**",
            "node_modules/**",
            ".stryker-tmp/**",
            "coverage/**",
            "scripts/**",
            "eslint.config.mjs",
            "vitest.config.ts",
        ],
    },
    ...tseslint.configs.strictTypeChecked,
    {
        languageOptions: {
            parserOptions: {
                project: ["./tsconfig.lint.json", "./tsconfig.app.json"],
            },
        },
        plugins: {
            "import-x": importPlugin,
        },
        settings: {
            // Sources import "./x.js". Without this the import rules do not find "./x.ts" and check nothing.
            "import-x/extensions": [".ts"],
            "import-x/resolver-next": [
                createNodeResolver({ extensions: [".ts", ".js"], extensionAlias: { ".js": [".ts", ".js"] } }),
            ],
        },
        rules: {
            // strictTypeChecked defaults restrict-template-expressions to
            // allowNumber:false. Interpolating a number into a message is
            // idiomatic and cannot throw or stringify to "[object Object]",
            // so the rule keeps its value against unknown/objects only.
            "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true }],
            // All three packages run noUncheckedIndexedAccess, which types every
            // array index as `T | undefined`. `!` is the language's designated
            // way to discharge a bounds invariant the compiler cannot see, and
            // it emits nothing. Enforcing no-non-null-assertion on top of that
            // flag would trade erased assertions for dead runtime branches --
            // including inside webhook-url.ts, whose SSRF checks Stryker scores
            // against a pinned floor. strict plus noUncheckedIndexedAccess carry
            // the safety this rule is meant to add.
            "@typescript-eslint/no-non-null-assertion": "off",
            // Disabled on evidence, not preference: this rule's autofix rewrote
            // three `x !== true` guards in wrapper/internal/routing.ts to `!x`
            // during this upgrade, which silently widened them to accept truthy
            // non-booleans such as 1 or "yes" -- the exact plain-JS input that
            // validator exists to reject. Every place it fires here, the value
            // crosses a JS-caller or wire boundary where the boolean type is a
            // promise the runtime does not keep.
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
            // The server marshals loosely-typed Clockify API responses through
            // tool and resource handlers that are async by SDK interface, so a
            // handler that awaits nothing is normal here.
            "@typescript-eslint/require-await": "off",
        },
    },
    {
        // The tool modules read Clockify wire responses through the generated
        // SDK types. Those types over-promise: the schema marks fields required
        // that the live API omits or sends as null (docs/api-behavior.md). Every
        // remaining finding here is a defensive `?.` or `??` on exactly such a
        // field, so the rule is judging the guards against a type the repo
        // already knows is wrong. Deleting them would bring those bugs back.
        files: ["src/tools/**/*.ts"],
        rules: {
            "@typescript-eslint/no-unnecessary-condition": "off",
        },
    },
    {
        // Request objects are built from the generated types, never asserted into them.
        files: ["src/**/*.ts"],
        rules: {
            "no-restricted-syntax": [
                "error",
                { selector: "TSAsExpression[typeAnnotation.type='TSNeverKeyword']", message: "Do not cast to never; build the generated request type." },
                { selector: "TSAsExpression > TSTypeReference > TSQualifiedName[left.name='ClockifyApi'][right.name=/Request$/]", message: "Annotate the request instead of asserting a generated request type." },
                { selector: "TSAsExpression > TSTypeReference > Identifier[name=/Request(Body)?$|^ClockifyRequestBody$/]", message: "Annotate the request instead of asserting a request type." },
            ],
        },
    },
    {
        // The strictTypeChecked rules disabled below all pay for themselves in
        // production code and cost more than they return in a test: a wrong
        // `!` in an assertion fails the test loudly, which is the test's job,
        // and a void-returning arrow shorthand in a mock is not confusing.
        files: ["tests/**/*.ts"],
        rules: {
            // A test exists to probe states the types call impossible and to keep
            // deprecated surface working, so these three read as noise there.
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
            "@typescript-eslint/no-unsafe-return": "off",
            "@typescript-eslint/no-unnecessary-type-assertion": "off",
            "@typescript-eslint/no-base-to-string": "off",
            "@typescript-eslint/restrict-template-expressions": "off",
            "@typescript-eslint/require-await": "off",
        },
    },
];
