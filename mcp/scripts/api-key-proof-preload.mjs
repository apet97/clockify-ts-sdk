// Loaded only in the proof child, before the actual HTTP binary or SDK.
import { createRequire, register } from "node:module";

register(
    "data:text/javascript," +
        encodeURIComponent(`
    export async function resolve(specifier, context, next) {
        const result = await next(specifier, context);
        if (/\\/remote\\/(?:postgres|sql|migrations|encryption|crypto|credentials|auth)\\.js$|\\/node_modules\\/pg\\//u.test(result.url)) {
            throw new Error("API-key startup loaded an OAuth/database module");
        }
        return result;
    }
`),
);
const require = createRequire(import.meta.url);
process.on("exit", () => {
    if (Object.keys(require.cache).some((path) => path.includes("/node_modules/pg/"))) {
        throw new Error("API-key service loaded the PostgreSQL driver through CommonJS");
    }
});
const localFetch = globalThis.fetch;
const mock = new URL(process.env.PROOF_UPSTREAM);
if (mock.hostname !== "127.0.0.1") throw new Error("proof requires loopback");
globalThis.fetch = (input, init) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    // No branch of this fetch can reach the network outside loopback.
    mock.pathname = url.pathname;
    mock.search = url.search;
    return localFetch(new Request(mock, req));
};
