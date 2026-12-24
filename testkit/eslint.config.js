export default [
    { ignores: ["dist/**", "node_modules/**"] },
    {
        files: ["**/*.mjs", "*.js"],
        languageOptions: {
            sourceType: "module",
            globals: Object.fromEntries([
                "process", "Buffer", "URL", "URLSearchParams", "Headers", "Request", "Response", "fetch", "crypto",
                "console", "structuredClone", "TextEncoder", "TextDecoder", "setTimeout", "clearTimeout", "AbortController", "AbortSignal", "DOMException", "Blob",
            ].map((name) => [name, "readonly"])),
        },
        rules: {
            "no-undef": "error",
            "no-unused-vars": ["error", { argsIgnorePattern: "^_", ignoreRestSiblings: true }],
            "no-unreachable": "error",
            "no-dupe-keys": "error",
            "no-dupe-args": "error",
            "no-constant-condition": "error",
            "no-fallthrough": "error",
            "no-unsafe-finally": "error",
            "no-redeclare": "error",
            "no-shadow-restricted-names": "error",
            "no-async-promise-executor": "error",
            "no-promise-executor-return": "error",
        },
    },
    {
        files: ["*.mjs"],
        rules: {
            "no-restricted-imports": ["error", { paths: [{ name: "node:util", importNames: ["isDeepStrictEqual"],
                message: "It compares prototypes and fails in Jest. Import the function from ./entry-shapes.mjs or ./plain-equal.mjs." }] }],
        },
    },
];
