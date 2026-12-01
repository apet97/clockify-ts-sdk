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
import { watchInterrupts } from "../interrupts.js";
import {
    AlreadyReportedError,
    printObject,
    printRecords,
    printWarning,
    requireColumns,
    rowLine,
    writeLine,
    type OutputRecord,
} from "../output.js";
import { isSuccess } from "../write-outcome.js";

import { parseIntArg, parseJson, readTextInput, resolveContext, rootProgram } from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import type { Services } from "./types.js";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const LISTEN_KEYS = ["event", "payload", "forwarded"];
const TRIGGER_KEYS = ["ok", "event", "url", "status"];
const RECOVER_KEYS = ["id", "event", "status", "statusCode", "retryCount", "respondedAt", "payload", "forwarded"];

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
        if (!/^[\x20-\x7e]+$/.test(secret)) throw new UsageError("--secret-stdin must be one line of printable ASCII.");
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

async function deliver(
    url: string,
    event: string | undefined,
    secret: string,
    body: string,
    signal?: AbortSignal,
): Promise<number> {
    try {
        const response = await fetch(url, {
            method: "POST",
            redirect: "manual",
            ...(signal && { signal }),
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

async function serve(
    port: number,
    quit: AbortController,
    handle: (request: IncomingMessage, response: ServerResponse) => Promise<boolean>,
): Promise<number | undefined> {
    const { createServer } = await import("node:http");
    const server = createServer();
    const stop = () => {
        server.close();
    };
    const interrupts = watchInterrupts(stop, () => {
        quit.abort();
        server.closeAllConnections();
    });
    try {
        await new Promise<void>((resolve, reject) => {
            server.on("close", resolve);
            server.on("error", (err) => {
                reject(new Error(`Could not listen on 127.0.0.1:${port}: ${err.message}`));
            });
            server.on("request", (request, response) => {
                handle(request, response).then((more) => {
                    if (!more) stop();
                }, reject);
            });
            server.listen(port, "127.0.0.1", () => {
                process.stderr.write(`Listening on http://127.0.0.1:${(server.address() as AddressInfo).port}\n`);
            });
        });
        return interrupts.exitCode();
    } finally {
        interrupts.release();
        server.close();
    }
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
        .option("--max <n>", "Stop after printing this many verified deliveries.", parseIntArg)
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 webhooks listen --webhook 64c777ddd3fcab07cfbb210c --forward http://localhost:3000/hooks\n" +
                "  $ echo local-secret | clk115 webhooks listen --secret-stdin --max 1 > delivery.json\n" +
                "\nClockify delivers to public https:// URLs only, so put your own tunnel in front of the port.\n" +
                "A delivery that the handler does not accept, or that cannot be printed, is answered with 500, and Clockify\n" +
                "sends it again. An interrupt before --max deliveries exits with 128 plus the signal number.\n",
        )
        .action(async function (this: Command, opts: SecretOptions & { port: number; forward?: string; max?: number }) {
            const output = resolveFlags(rootProgram(this));
            if (output.mode === "csv") throw new UsageError("webhooks listen prints JSON lines; --output csv does not apply.");
            requireColumns(LISTEN_KEYS, output);
            const secret = await signingSecret(this, services, opts);
            const quit = new AbortController();
            const { forward, max } = opts;
            let taken = 0;
            let printed = 0;
            let unwritten = 0;
            const print = async (delivery: OutputRecord) => {
                try {
                    await writeLine(rowLine(delivery, output));
                } catch (error) {
                    unwritten += 1;
                    throw new Error(`The delivery could not be printed: ${reason(error)}`);
                }
                printed += 1;
            };
            const receiver = createWebhookReceiver({
                expectedToken: secret,
                handlers: {},
                onUnhandled: async ({ event, payload }) => {
                    if (taken === max) throw new Error(`--max ${max} was reached.`);
                    taken += 1;
                    let status: number | undefined;
                    try {
                        if (forward !== undefined) status = await deliver(forward, event, secret, JSON.stringify(payload), quit.signal);
                        await print({ event: event ?? null, payload, ...(status !== undefined && { forwarded: status }) });
                    } catch (error) {
                        taken -= 1;
                        throw error;
                    }
                    if (status !== undefined && !isSuccess(status)) throw new Error(`${forward ?? ""} answered ${status}`);
                },
                onError: (error) => {
                    printWarning(reason(error), output);
                },
            });
            const interrupted = await serve(opts.port, quit, async (request, response) => {
                await receiver.node(request, response);
                if (response.statusCode !== 200) printWarning(`Answered ${response.statusCode} to ${request.method ?? ""}.`, output);
                return unwritten === 0 && printed !== max;
            });
            if (unwritten > 0) throw new AlreadyReportedError();
            if (interrupted !== undefined && max !== undefined && printed < max) throw new AlreadyReportedError(interrupted);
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
            requireColumns(TRIGGER_KEYS, output);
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
            printObject({ ok: isSuccess(status), event, url: opts.url, status }, { ...output, applied: true });
            if (!isSuccess(status)) throw new AlreadyReportedError();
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
                "so a handler that runs twice must recognise a record it already has. An interrupt, or a failure after the\n" +
                "first delivery, still prints what was listed and forwarded until then.\n",
        )
        .action(async function (
            this: Command,
            id: string,
            opts: { status: "FAILED" | "RETRYING"; forward?: string; limit: number },
        ) {
            requireColumns(RECOVER_KEYS, resolveFlags(rootProgram(this)));
            const { client, workspaceId, output } = await resolveContext(this, services);
            const { forward, limit, status } = opts;
            const secret = forward === undefined ? "" : await webhookSecret(client, workspaceId, id);
            const rows: OutputRecord[] = [];
            let refused = 0;
            const print = () => {
                printRecords(rows, { ...output, applied: forward !== undefined });
            };
            const quit = new AbortController();
            const interrupts = watchInterrupts(
                () => {
                    printWarning("Finishing the delivery in progress. Interrupt again to give it up.", output);
                },
                () => {
                    quit.abort();
                },
            );
            const events = undeliveredWebhookEvents(client, { workspaceId, webhookId: id, status, signal: quit.signal });
            try {
                for await (const { body, payload, ...row } of events) {
                    if (interrupts.exitCode() !== undefined) break;
                    if (rows.length === limit) {
                        printWarning(`--limit ${limit} was reached; there are more deliveries.`, output);
                        break;
                    }
                    let forwarded: number | string | undefined;
                    if (forward !== undefined) {
                        forwarded = body === undefined
                            ? "no recorded body"
                            : await deliver(forward, row.event, secret, body, quit.signal).catch(reason);
                        if (typeof forwarded !== "number" || !isSuccess(forwarded)) refused += 1;
                    }
                    const recorded = output.mode !== "table" && { payload: payload ?? body ?? null };
                    rows.push({ ...row, ...recorded, ...(forwarded !== undefined && { forwarded }) });
                }
            } catch (err) {
                if (interrupts.exitCode() === undefined) {
                    if (rows.length > 0) print();
                    throw err;
                }
            } finally {
                interrupts.release();
            }
            const interrupted = interrupts.exitCode();
            if (interrupted === undefined || rows.length > 0) print();
            if (refused > 0) printWarning(`${refused} of ${rows.length} deliveries were not accepted.`, output);
            if (refused > 0 || interrupted !== undefined) throw new AlreadyReportedError(interrupted);
        });
}
