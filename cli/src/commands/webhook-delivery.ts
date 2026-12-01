import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { CLOCKIFY_WEBHOOK_EVENT_NAMES } from "clockify-sdk-ts-115/webhook-events";
import {
    CLOCKIFY_SIGNATURE_HEADER,
    CLOCKIFY_WEBHOOK_EVENT_HEADER,
    createWebhookReceiver,
    undeliveredWebhookEvents,
} from "clockify-sdk-ts-115/webhooks";
import { InvalidArgumentError, Option, type Command } from "commander";

import type { ClockifyClient } from "../client.js";
import { UsageError } from "../failure.js";
import { resolveFlags } from "../flags.js";
import { AlreadyReportedError, printNdjson, printObject, printRecords, printWarning } from "../output.js";

import { parseIntArg, parseJson, readTextInput, resolveContext, rootProgram } from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import type { Services } from "./types.js";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

interface SecretOptions {
    webhook?: string;
    secretStdin?: boolean;
}

function parsePort(value: string): number {
    const port = value === "0" ? 0 : parseIntArg(value);
    if (port > 65_535) throw new InvalidArgumentError("must be at most 65535.");
    return port;
}

function parseLoopbackUrl(value: string): string {
    const url = URL.canParse(value) ? new URL(value) : undefined;
    if (url?.protocol !== "http:" || !LOOPBACK.has(url.hostname) || url.username !== "" || url.password !== "") {
        throw new InvalidArgumentError("must be an http:// URL on localhost, 127.0.0.1 or [::1].");
    }
    return url.href;
}

function parseDeliveryStatus(value: string): "FAILED" | "RETRYING" {
    const status = value.toUpperCase();
    if (status !== "FAILED" && status !== "RETRYING") throw new InvalidArgumentError("must be FAILED or RETRYING.");
    return status;
}

async function signingSecret(command: Command, services: Services, { webhook, secretStdin }: SecretOptions): Promise<string> {
    if ((webhook === undefined) === (secretStdin !== true)) {
        throw new UsageError("Provide the signing secret with exactly one of --webhook <id> and --secret-stdin.");
    }
    if (webhook === undefined) {
        const secret = (readTextInput("-", "--secret-stdin") ?? "").trim();
        if (secret === "") throw new UsageError("--secret-stdin read nothing; provide the webhook's signing secret on stdin.");
        return secret;
    }
    const { client, workspaceId } = await resolveContext(command, services);
    return await webhookSecret(client, workspaceId, webhook);
}

async function webhookSecret(client: ClockifyClient, workspaceId: string, webhookId: string): Promise<string> {
    const { authToken } = await client.webhooks.get({ workspaceId, webhookId });
    if (!authToken) throw new Error(`Clockify did not return the signing secret of webhook ${webhookId}.`);
    return authToken;
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function deliver(url: string, event: string | undefined, secret: string, body: string): Promise<number> {
    try {
        const response = await fetch(url, {
            method: "POST",
            redirect: "manual",
            headers: {
                "Content-Type": "application/json",
                [CLOCKIFY_SIGNATURE_HEADER]: secret,
                ...(event !== undefined && { [CLOCKIFY_WEBHOOK_EVENT_HEADER]: event }),
            },
            body,
        });
        await response.body?.cancel();
        return response.status;
    } catch (error) {
        const { cause } = error as { cause?: unknown };
        throw new Error(`Could not reach ${url}: ${reason(cause ?? error)}`);
    }
}

const accepted = (status: number) => status >= 200 && status < 300;

async function serve(
    port: number,
    handle: (request: IncomingMessage, response: ServerResponse) => Promise<boolean>,
): Promise<void> {
    const { createServer } = await import("node:http");
    await new Promise<void>((resolve, reject) => {
        const stop = () => {
            process.off("SIGINT", stop);
            process.off("SIGTERM", stop);
            server.close(() => {
                resolve();
            });
            server.closeIdleConnections();
        };
        const server = createServer((request, response) => {
            response.setHeader("Connection", "close");
            handle(request, response).then((more) => {
                if (!more) stop();
            }, reject);
        });
        server.on("error", (err) => {
            reject(new Error(`Could not listen on 127.0.0.1:${port}: ${err.message}`));
        });
        server.listen(port, "127.0.0.1", () => {
            process.stderr.write(`Listening on http://127.0.0.1:${(server.address() as AddressInfo).port}\n`);
        });
        process.on("SIGINT", stop);
        process.on("SIGTERM", stop);
    });
}

const secretOptions = (command: Command): Command =>
    command
        .option("--webhook <id>", "Webhook whose signing secret is used. It is read from Clockify.")
        .option("--secret-stdin", "Read the signing secret from stdin instead. Needs no credentials.");

export function registerWebhookDeliveryCommands(webhooks: Command, services: Services): void {
    leafCommand(webhooks, "events", "read")
        .description("List the event names a webhook can subscribe to. Needs no credentials.")
        .addHelpText("after", "\nExamples:\n  $ clk115 webhooks events\n")
        .action(function (this: Command) {
            printRecords(CLOCKIFY_WEBHOOK_EVENT_NAMES.map((event) => ({ event })), resolveFlags(rootProgram(this)));
        });

    secretOptions(leafCommand(webhooks, "listen", "local"))
        .description("Receive deliveries on a loopback port, verify each one and print it as a JSON line.")
        .addOption(new Option("--port <n>", "Loopback port; 0 picks a free one.").argParser(parsePort).default(4040))
        .addOption(
            new Option("--forward <url>", "Pass each verified delivery to this loopback URL and answer as it does.").argParser(parseLoopbackUrl),
        )
        .option("--max <n>", "Stop after this many verified deliveries.", parseIntArg)
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 webhooks listen --webhook 64c777ddd3fcab07cfbb210c --forward http://localhost:3000/hooks\n" +
                "  $ echo local-secret | clk115 webhooks listen --secret-stdin --max 1 > delivery.json\n" +
                "\nClockify delivers to public https:// URLs only, so put your own tunnel in front of the port.\n" +
                "A delivery the handler does not accept is answered with 500, and Clockify sends it again.\n",
        )
        .action(async function (this: Command, opts: SecretOptions & { port: number; forward?: string; max?: number }) {
            const output = resolveFlags(rootProgram(this));
            const secret = await signingSecret(this, services, opts);
            let received = 0;
            const receiver = createWebhookReceiver({
                expectedToken: secret,
                handlers: {},
                onUnhandled: async ({ event, payload }) => {
                    received += 1;
                    const forwarded = opts.forward && (await deliver(opts.forward, event, secret, JSON.stringify(payload)));
                    printNdjson({ event: event ?? null, payload, ...(forwarded && { forwarded }) }, output);
                    if (forwarded && !accepted(forwarded)) throw new Error(`${opts.forward ?? ""} answered ${forwarded}`);
                },
                onError: (error) => {
                    printWarning(reason(error), output);
                },
            });
            await serve(opts.port, async (request, response) => {
                await receiver.node(request, response);
                if (response.statusCode !== 200) printWarning(`Answered ${response.statusCode} to ${request.method ?? ""}.`, output);
                return opts.max === undefined || received < opts.max;
            });
        });

    secretOptions(leafCommand(webhooks, "trigger <event>", "local"))
        .description("Send a signed delivery to a handler on this machine.")
        .requiredOption("--data <json>", "The payload as JSON, as @file, or as - for stdin.")
        .addOption(new Option("--url <url>", "Loopback URL of the handler.").argParser(parseLoopbackUrl).default("http://127.0.0.1:4040/"))
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ echo local-secret | clk115 webhooks trigger NEW_TAG --secret-stdin --data '{\"id\":\"t1\",\"name\":\"focus\"}'\n" +
                "  $ clk115 webhooks trigger NEW_TIME_ENTRY --webhook 64c777ddd3fcab07cfbb210c --data @entry.json --url http://localhost:3000/hooks\n",
        )
        .action(async function (this: Command, name: string, opts: SecretOptions & { data: string; url: string }) {
            const output = resolveFlags(rootProgram(this));
            const event = name.toUpperCase();
            if (!(CLOCKIFY_WEBHOOK_EVENT_NAMES as readonly string[]).includes(event)) {
                throw new UsageError(`Unknown webhook event: ${name}. Run \`clk115 webhooks events\` for the names.`);
            }
            if (opts.data === "-" && opts.secretStdin) {
                throw new UsageError("--data - and --secret-stdin both read stdin; provide the payload as @file.");
            }
            const payload = parseJson(readTextInput(opts.data, "--data") ?? "", "--data");
            if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
                throw new UsageError("--data must be a JSON object.");
            }
            const secret = await signingSecret(this, services, opts);
            const status = await deliver(opts.url, event, secret, JSON.stringify(payload));
            printObject({ ok: accepted(status), event, url: opts.url, status }, output);
            if (!accepted(status)) throw new AlreadyReportedError();
        });

    leafCommand(webhooks, "recover <id>", "local")
        .description("List the deliveries of a webhook that Clockify could not complete, and optionally hand them to a local handler.")
        .option("--status <status>", "Delivery state to list: FAILED or RETRYING.", parseDeliveryStatus, "FAILED")
        .addOption(new Option("--forward <url>", "Send each recorded body, signed, to this loopback URL.").argParser(parseLoopbackUrl))
        .option("--limit <n>", "List at most this many deliveries.", parseIntArg, 100)
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 webhooks recover 64c777ddd3fcab07cfbb210c\n" +
                "  $ clk115 webhooks recover 64c777ddd3fcab07cfbb210c --forward http://localhost:3000/hooks --json\n" +
                "\nClockify keeps its delivery log for 7 days. The log does not change when a delivery is forwarded,\n" +
                "so a handler that runs twice must recognise a record it already has.\n",
        )
        .action(async function (
            this: Command,
            id: string,
            opts: { status: "FAILED" | "RETRYING"; forward?: string; limit: number },
        ) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            const { forward } = opts;
            const secret = forward === undefined ? "" : await webhookSecret(client, workspaceId, id);
            const rows = [];
            let refused = 0;
            for await (const { body, payload, ...row } of undeliveredWebhookEvents(client, { workspaceId, webhookId: id, status: opts.status })) {
                let forwarded: number | string | undefined;
                if (forward !== undefined) {
                    forwarded = body === undefined ? "no recorded body" : await deliver(forward, row.event, secret, body).catch(reason);
                    if (typeof forwarded !== "number" || !accepted(forwarded)) refused += 1;
                }
                rows.push({ ...row, ...(output.mode !== "table" && { payload: payload ?? body ?? null }), ...(forwarded !== undefined && { forwarded }) });
                if (rows.length >= opts.limit) break;
            }
            printRecords(rows, output);
            if (refused > 0) {
                printWarning(`${refused} of ${rows.length} deliveries were not accepted.`, output);
                throw new AlreadyReportedError();
            }
        });
}
