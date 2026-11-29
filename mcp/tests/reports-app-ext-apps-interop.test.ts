// @vitest-environment happy-dom
/// <reference lib="dom" />

/**
 * reports-app-widget.test.ts mocks `@modelcontextprotocol/ext-apps/app-with-deps`
 * wholesale, so it passes against any ext-apps version. This suite drives the
 * REAL View-side `App` (the exact entry and constructor arguments widget.ts
 * uses) against the REAL host-side `AppBridge` over a linked in-memory
 * transport, pinning the ext-apps runtime contract the widget depends on:
 * handshake + host context, toolinput/toolresult events, callServerTool,
 * sendMessage, requestDisplayMode, and teardown.
 *
 * ext-apps 2.x under `strict: true` THROWS when a one-shot handler
 * (`toolinput`, `toolresult`, `onteardown`, ...) is registered after
 * `connect()` finished the ui/initialize handshake, so every listener here
 * is attached before connect -- exactly the order widget.ts's start() uses.
 */
import { InMemoryTransport } from "@modelcontextprotocol/client";
import { AppBridge } from "@modelcontextprotocol/ext-apps/app-bridge";
import { App } from "@modelcontextprotocol/ext-apps/app-with-deps";
import { afterEach, describe, expect, it } from "vitest";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function connectPair(
    beforeConnect: (app: App) => void = () => {},
): Promise<{ app: App; bridge: AppBridge }> {
    const bridge = new AppBridge(
        null,
        { name: "interop-host", version: "0.0.0" },
        { serverTools: {}, message: { text: {} } },
        { hostContext: { theme: "dark", displayMode: "inline" } },
    );
    const app = new App(
        { name: "ClockifyReportsLedger", version: "1.0.0" },
        { availableDisplayModes: ["inline", "fullscreen"] },
        // widget.ts passes autoResize: true. ext-apps never disconnects the
        // auto-resize ResizeObserver on close(), so a fixture that closes the
        // pair drives the same mechanism explicitly instead (see the resize
        // test below) and keeps its disposer.
        { autoResize: false, strict: true },
    );
    beforeConnect(app);
    const [viewTransport, hostTransport] = InMemoryTransport.createLinkedPair();
    const initialized = new Promise<void>((resolve) => {
        bridge.oninitialized = () => resolve();
    });
    await bridge.connect(hostTransport);
    await app.connect(viewTransport);
    await initialized;
    cleanups.push(async () => {
        await app.close();
        await bridge.close();
    });
    return { app, bridge };
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

describe("ext-apps 2.x View/host interop for the Reports App", () => {
    it("completes the strict handshake and exposes host context and capabilities", async () => {
        const { app, bridge } = await connectPair();

        expect(app.getHostContext()).toMatchObject({ theme: "dark", displayMode: "inline" });
        expect(app.getHostCapabilities()).toMatchObject({ serverTools: {} });
        expect(bridge.getAppCapabilities()).toMatchObject({
            availableDisplayModes: ["inline", "fullscreen"],
        });
        expect(bridge.getAppVersion()).toMatchObject({ name: "ClockifyReportsLedger" });
    });

    it("delivers toolinput and toolresult notifications to addEventListener listeners", async () => {
        const input = deferred<unknown>();
        const result = deferred<unknown>();
        const { bridge } = await connectPair((app) => {
            app.addEventListener("toolinput", (params) => input.resolve(params));
            app.addEventListener("toolresult", (params) => result.resolve(params));
        });

        await bridge.sendToolInput({ arguments: { summaryFilter: { groups: ["PROJECT"] } } });
        await expect(input.promise).resolves.toEqual({
            arguments: { summaryFilter: { groups: ["PROJECT"] } },
        });

        await bridge.sendToolResult({
            content: [{ type: "text", text: "{}" }],
            structuredContent: { ok: true },
            _meta: { "io.github.apet97.clockify115/reports-dashboard": { version: 1 } },
        });
        await expect(result.promise).resolves.toMatchObject({
            structuredContent: { ok: true },
            _meta: { "io.github.apet97.clockify115/reports-dashboard": { version: 1 } },
        });
    });

    it("rejects a one-shot listener registered after the strict handshake", async () => {
        const { app } = await connectPair();

        expect(() => app.addEventListener("toolinput", () => {})).toThrow(
            /registered after connect\(\) completed/u,
        );
    });

    it("proxies callServerTool, sendMessage, and requestDisplayMode through the host", async () => {
        const { app, bridge } = await connectPair();
        const calls: unknown[] = [];
        bridge.oncalltool = async (params) => {
            calls.push(params);
            return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
        };
        const messages: unknown[] = [];
        bridge.onmessage = async (params) => {
            messages.push(params);
            return {};
        };
        bridge.onrequestdisplaymode = async ({ mode }) => ({ mode });

        await expect(
            app.callServerTool({ name: "clockify_reports_summary", arguments: { page: 1 } }),
        ).resolves.toMatchObject({ structuredContent: { ok: true } });
        expect(calls).toMatchObject([
            { name: "clockify_reports_summary", arguments: { page: 1 } },
        ]);

        await app.sendMessage({ role: "user", content: [{ type: "text", text: "explain" }] });
        expect(messages).toMatchObject([
            { role: "user", content: [{ type: "text", text: "explain" }] },
        ]);

        await expect(app.requestDisplayMode({ mode: "fullscreen" })).resolves.toEqual({
            mode: "fullscreen",
        });
    });

    it("reports View size changes to the host (the autoResize mechanism)", async () => {
        const { app, bridge } = await connectPair();
        const size = deferred<{ width?: number; height?: number }>();
        bridge.onsizechange = (params) => size.resolve(params);

        const stopResizing = app.setupSizeChangedNotifications();
        try {
            const reported = await size.promise;
            expect(reported.width).toEqual(expect.any(Number));
            expect(reported.height).toEqual(expect.any(Number));
        } finally {
            stopResizing();
            await new Promise<void>((resolve) => setImmediate(resolve));
        }
    });

    it("runs the View teardown handler when the host tears the resource down", async () => {
        let tornDown = false;
        const { bridge } = await connectPair((app) => {
            app.onteardown = async () => {
                tornDown = true;
                return {};
            };
        });

        await bridge.teardownResource({});
        expect(tornDown).toBe(true);
    });
});
