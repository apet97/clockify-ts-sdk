// Preloaded only in the measured MCP process, including a reviewer-supplied dist.
// Deliver each newline-delimited frame in its own async context. Parallel MCP calls
// then carry distinct attribution through the SDK's normal fetch path.
import { AsyncLocalStorage } from "node:async_hooks";
import { Socket } from "node:net";
import { StringDecoder } from "node:string_decoder";

const upstream = new URL(process.env.CLOCKIFY_BASE_URL);
const { origin } = upstream;
if (upstream.protocol !== "http:" || upstream.hostname !== "127.0.0.1") throw new Error("Expected synthetic loopback server");
const context = new AsyncLocalStorage();
const decoder = new StringDecoder("utf8");
const emit = process.stdin.emit;
let buffered = "", call = 0;
process.stdin.emit = function (event, ...args) {
    if (event !== "data") return emit.call(this, event, ...args);
    buffered += decoder.write(args[0]);
    let end;
    while ((end = buffered.indexOf("\n")) >= 0) {
        const line = buffered.slice(0, end + 1);
        buffered = buffered.slice(end + 1);
        const index = JSON.parse(line).method === "tools/call" ? process.env.BENCH_CONNECTION + "/" + ++call : null;
        context.run(index, () => emit.call(this, event, Buffer.from(line)));
    }
    return true;
};

// Also cover SDK builds that supply their own HTTP client instead of global fetch.
const connect = Socket.prototype.connect;
Socket.prototype.connect = function (...args) {
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    const options = typeof first === "object" ? first : { port: first, host: args[1] };
    if (options.path || options.host !== upstream.hostname || Number(options.port) !== Number(upstream.port))
        throw new Error("Benchmark blocked a socket outside its assigned loopback port");
    return connect.apply(this, args);
};

const fetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
    if (new URL(input instanceof Request ? input.url : input).origin !== origin)
        throw new Error("Benchmark blocked an upstream outside its assigned loopback port");
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (context.getStore()) headers.set("x-benchmark-call", String(context.getStore()));
    return fetch(input, { ...init, headers, redirect: "error" });
};
