// Loopback fault server for the operational qualification harness.
// It speaks just enough of Clockify's client routes to drive the SDK:
//   GET  .../user                          a small JSON object
//   GET  .../workspaces/:ws/clients        paginated list (page, page-size, Last-Page header)
//   POST .../workspaces/:ws/clients        create; the new id is readable after an optional lag
//   GET  .../workspaces/:ws/clients/:id    by-id read
// Every fault is a field of the scenario; see README.md for the table.
import { createServer } from "node:http";

const ROUTE_FIELDS = [
    "latencyMs", "jitterMs", "rampMsPerRequest",
    "errorRate", "errorStatus",
    "body", "dribble",
    "readAfterCreateLagMs", "lagResponse",
];

// Clockify's own refusal at the Trial limit, observed with no Retry-After or X-RateLimit-* header.
const RATE_LIMIT_BODY = (rps) => JSON.stringify({
    message: "Too many requests!",
    code: 429,
    rateLimitCode: null,
    customMessage: `You have reached limit of ${rps} requests per second allowed on Trial plan.`,
});

export const idFor = (index) => index.toString(16).padStart(24, "0");

function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function routeOf(method, pathname) {
    if (method === "GET" && /\/user$/.test(pathname)) return { name: "user" };
    const match = /\/workspaces\/([^/]+)\/clients(?:\/([^/]+))?$/.exec(pathname);
    if (!match) return { name: "other" };
    if (match[2]) return method === "GET" ? { name: "get", id: decodeURIComponent(match[2]) } : { name: "other" };
    if (method === "GET") return { name: "list" };
    if (method === "POST") return { name: "create" };
    return { name: "other" };
}

function tokenBucket({ rps, burst = rps }) {
    let tokens = burst;
    let last = performance.now();
    return () => {
        const now = performance.now();
        tokens = Math.min(burst, tokens + ((now - last) / 1000) * rps);
        last = now;
        if (tokens < 1) return false;
        tokens -= 1;
        return true;
    };
}

/**
 * @param {object} scenario
 *   seed, total, itemBytes, rateLimit {rps, burst, retryAfter}, plus any ROUTE_FIELDS
 *   at the top level (all routes) or under routes.{user,list,create,get} (one route).
 */
export async function startFaultServer(scenario = {}) {
    const random = mulberry32(scenario.seed ?? 1);
    const total = scenario.total ?? 0;
    const padding = "x".repeat(scenario.itemBytes ?? 0);
    const allow = scenario.rateLimit ? tokenBucket(scenario.rateLimit) : () => true;
    const created = new Map();
    const sockets = new Set();
    const stats = {
        requests: 0, byRoute: {}, statuses: {}, rateLimited: 0, createsLanded: 0,
        connectionsOpened: 0, inFlight: 0, inFlightPeak: 0,
    };

    const settings = (route) => {
        const merged = {};
        for (const field of ROUTE_FIELDS) {
            const own = scenario.routes?.[route]?.[field];
            merged[field] = own !== undefined ? own : scenario[field];
        }
        return merged;
    };
    const client = (index) => ({ id: idFor(index), name: `client-${index}`, workspaceId: "ws", archived: false, address: "", note: padding });

    const server = createServer((request, response) => {
        const arrival = stats.requests;
        stats.requests += 1;
        stats.inFlight += 1;
        stats.inFlightPeak = Math.max(stats.inFlightPeak, stats.inFlight);
        response.on("close", () => { stats.inFlight -= 1; });
        const url = new URL(request.url ?? "/", "http://loopback");
        const route = routeOf(request.method ?? "GET", url.pathname);
        stats.byRoute[route.name] = (stats.byRoute[route.name] ?? 0) + 1;
        const s = settings(route.name);
        const admitted = allow();
        const delay = Math.max(0, (s.latencyMs ?? 0) + (s.rampMsPerRequest ?? 0) * arrival + ((random() * 2) - 1) * (s.jitterMs ?? 0));
        const failed = random() < (s.errorRate ?? 0);
        const chunks = [];
        request.on("data", (chunk) => chunks.push(chunk));
        request.on("end", () => setTimeout(() => {
            if (response.destroyed) return;
            if (!admitted) {
                stats.rateLimited += 1;
                const headers = { "content-type": "application/json" };
                if (scenario.rateLimit.retryAfter !== undefined) headers["retry-after"] = String(scenario.rateLimit.retryAfter);
                return send(response, 429, RATE_LIMIT_BODY(scenario.rateLimit.rps), headers);
            }
            if (failed) {
                const status = s.errorStatus ?? 503;
                return send(response, status, JSON.stringify({ message: "Service unavailable", code: status }));
            }
            answer(route, url, Buffer.concat(chunks).toString("utf8"), s, response);
        }, delay));
    });

    function send(response, status, body, headers = { "content-type": "application/json" }) {
        stats.statuses[status] = (stats.statuses[status] ?? 0) + 1;
        response.writeHead(status, { ...headers, "content-length": Buffer.byteLength(body) });
        response.end(body);
    }

    function answer(route, url, requestBody, s, response) {
        if (route.name === "user") return deliver(response, { id: idFor(0), name: "qualification", activeWorkspace: "ws" }, s);
        if (route.name === "list") {
            const page = Number(url.searchParams.get("page") ?? 1);
            const size = Number(url.searchParams.get("page-size") ?? 50);
            const start = (page - 1) * size;
            const end = Math.min(total, start + size);
            const items = [];
            for (let i = start; i < end; i += 1) items.push(client(i));
            return deliver(response, items, s, { "last-page": String(end >= total) });
        }
        if (route.name === "create") {
            const index = total + created.size;
            const name = safeName(requestBody) ?? `client-${index}`;
            created.set(idFor(index), performance.now());
            stats.createsLanded += 1;
            return deliver(response, { ...client(index), name }, s, {}, 201);
        }
        if (route.name === "get") {
            const createdAt = created.get(route.id);
            const index = Number.parseInt(route.id, 16);
            const known = createdAt !== undefined || (Number.isInteger(index) && index < total && idFor(index) === route.id);
            const lagging = createdAt !== undefined && performance.now() - createdAt < (s.readAfterCreateLagMs ?? 0);
            if (!known || (lagging && s.lagResponse !== 400)) {
                return send(response, 404, JSON.stringify({ message: "Client not found", code: 404 }));
            }
            if (lagging) return send(response, 400, JSON.stringify({ message: "Client doesn't belong to Workspace", code: 400 }));
            return deliver(response, client(index), s);
        }
        return send(response, 404, JSON.stringify({ message: "No such route on the fault server", code: 404 }));
    }

    function deliver(response, value, s, extraHeaders = {}, status = 200) {
        const body = JSON.stringify(value);
        const mode = s.body ?? "normal";
        if (mode === "normal") return send(response, status, body, { "content-type": "application/json", ...extraHeaders });
        stats.statuses[status] = (stats.statuses[status] ?? 0) + 1;
        if (mode === "malformed") {
            const cut = body.slice(0, Math.max(1, Math.floor(body.length / 2)));
            response.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(cut), ...extraHeaders });
            return response.end(cut);
        }
        // reset, stall and dribble promise the whole body in content-length, then misbehave.
        response.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body) + (mode === "reset" ? 1000 : 0), ...extraHeaders });
        if (mode === "reset") {
            response.write(body.slice(0, 7));
            return setTimeout(() => response.socket?.destroy(), 5);
        }
        if (mode === "stall") return response.flushHeaders();
        const { chunkBytes = 16, intervalMs = 100 } = s.dribble ?? {};
        let offset = 0;
        const tick = () => {
            if (response.destroyed) return;
            response.write(body.slice(offset, offset + chunkBytes));
            offset += chunkBytes;
            if (offset >= body.length) return response.end();
            setTimeout(tick, intervalMs);
        };
        response.flushHeaders();
        setTimeout(tick, intervalMs);
    }

    server.on("connection", (socket) => {
        stats.connectionsOpened += 1;
        sockets.add(socket);
        socket.on("close", () => sockets.delete(socket));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

    return {
        url: `http://127.0.0.1:${server.address().port}`,
        stats: () => ({ ...structuredClone(stats), openSockets: sockets.size }),
        close: () => new Promise((resolve) => {
            server.closeAllConnections();
            server.close(() => resolve());
        }),
    };
}

function safeName(text) {
    try {
        const name = JSON.parse(text)?.name;
        return typeof name === "string" ? name : undefined;
    } catch {
        return undefined;
    }
}

// A loopback URL whose port was just released, so connecting to it is refused.
export async function closedPortUrl() {
    const server = createServer();
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    await new Promise((resolve) => server.close(resolve));
    return `http://127.0.0.1:${port}`;
}
