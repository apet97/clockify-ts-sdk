import { Command } from "commander";
import { describe, expect, it } from "vitest";

import type { ClockifyClient } from "../src/client.js";
import { registerSharedReportsCommand } from "../src/commands/sharedReports.js";
import { registerTagsCommand } from "../src/commands/tags.js";
import { registerUsersCommand } from "../src/commands/users.js";

import { lastJson, makeProgram } from "./read-commands.helpers.js";

const VALID_SHARED_REPORT_FILTER = JSON.stringify({
    dateRangeStart: "2026-06-01",
    dateRangeEnd: "2026-06-30",
    exportType: "JSON",
});

describe("users, tags, and shared report read branches", () => {
    it("users list applies name and limit filters", async () => {
        const calls: Record<string, unknown>[] = [];
        const client = {
            users: {
                list: async (req: Record<string, unknown>) => {
                    calls.push(req);
                    return [{ id: "u-1", name: "Ana", email: "a@example.test", status: "ACTIVE" }];
                },
            },
        };
        await makeProgram(registerUsersCommand, client as unknown as ClockifyClient).parseAsync([
            "node",
            "clk115",
            "--json",
            "users",
            "list",
            "--limit",
            "999",
            "--name",
            "Ana",
        ]);
        expect(calls[0]).toMatchObject({
            workspaceId: "ws-1",
            "page-size": 200,
            name: "Ana",
            "include-roles": false,
        });
        expect((lastJson() as Array<Record<string, unknown>>)[0]).toMatchObject({
            id: "u-1",
            email: "a@example.test",
        });
    });

    it("users update-profile sends only supplied optional profile fields", async () => {
        const calls: Record<string, unknown>[] = [];
        const client = {
            memberProfiles: {
                update: async (req: Record<string, unknown>) => {
                    calls.push(req);
                    return { id: req.userId };
                },
            },
        };
        await makeProgram(registerUsersCommand, client as unknown as ClockifyClient).parseAsync([
            "node",
            "clk115",
            "--json",
            "users",
            "update-profile",
            "u-1",
            "--name",
            "Ana",
            "--image-url",
            "https://img",
            "--remove-image",
            "--week-start",
            "MONDAY",
            "--work-capacity",
            "PT8H",
            "--working-days",
            "MONDAY",
            "TUESDAY",
        ]);
        expect(calls[0]!.body).toMatchObject({
            name: "Ana",
            imageUrl: "https://img",
            removeProfileImage: true,
            weekStart: "MONDAY",
            workCapacity: "PT8H",
            workingDays: ["MONDAY", "TUESDAY"],
        });
    });

    it("users me works before a workspace is configured", async () => {
        const client = {
            users: { getCurrentUser: async () => ({ id: "u-me", email: "me@example.test" }) },
        };
        const program = new Command();
        program.exitOverride();
        program.option("--json", "Emit JSON.", false);
        registerUsersCommand(program, {
            loadConfig: () => ({ apiKey: "k" }),
            buildClient: () => client as unknown as ClockifyClient,
        });
        await program.parseAsync(["node", "clk115", "--json", "users", "me"]);
        expect(lastJson()).toMatchObject({ id: "u-me", email: "me@example.test" });
    });

    it("users update-profile normalises --week-start case and rejects unknown days", async () => {
        const calls: Record<string, unknown>[] = [];
        const client = {
            memberProfiles: {
                update: async (req: Record<string, unknown>) => {
                    calls.push(req);
                    return { id: req.userId };
                },
            },
        };
        const build = () => makeProgram(registerUsersCommand, client as unknown as ClockifyClient);

        await build().parseAsync([
            "node",
            "clk115",
            "--json",
            "users",
            "update-profile",
            "u-1",
            "--week-start",
            "monday",
        ]);
        expect((calls[0]!.body as Record<string, unknown>).weekStart).toBe("MONDAY");

        await expect(
            build().parseAsync([
                "node",
                "clk115",
                "--json",
                "users",
                "update-profile",
                "u-1",
                "--week-start",
                "Mondayy",
            ]),
        ).rejects.toThrow(/--week-start must be one of/);
        expect(calls.length).toBe(1);

        await expect(
            build().parseAsync([
                "node",
                "clk115",
                "--json",
                "users",
                "update-profile",
                "u-1",
                "--working-days",
                "MONDAY",
                "FUNDAY",
            ]),
        ).rejects.toThrow(/--working-days entries must be one of/);
        expect(calls.length).toBe(1);
    });

    it("shared-reports view works before a workspace is configured", async () => {
        const calls: Record<string, unknown>[] = [];
        const encoder = new TextEncoder();
        const client = {
            sharedReports: {
                view: async (req: Record<string, unknown>) => {
                    calls.push(req);
                    return {
                        arrayBuffer: async () => encoder.encode('{"ok":true}').buffer,
                    };
                },
            },
        };
        const program = new Command();
        program.exitOverride();
        program.option("--json", "Emit JSON.", false);
        registerSharedReportsCommand(program, {
            loadConfig: () => ({ apiKey: "k" }),
            buildClient: () => client as unknown as ClockifyClient,
        });
        await program.parseAsync(["node", "clk115", "--json", "shared-reports", "view", "sr-1"]);
        expect(calls[0]).toEqual({ sharedReportId: "sr-1", exportType: "JSON_V1" });
    });

    it("shared-reports view forwards --time-view-mode and rejects an unknown mode locally", async () => {
        const calls: Record<string, unknown>[] = [];
        const encoder = new TextEncoder();
        const client = {
            sharedReports: {
                view: async (req: Record<string, unknown>) => {
                    calls.push(req);
                    return { arrayBuffer: async () => encoder.encode('{"ok":true}').buffer };
                },
            },
        };
        const build = () => {
            const program = new Command();
            program.exitOverride();
            program.option("--json", "Emit JSON.", false);
            registerSharedReportsCommand(program, {
                loadConfig: () => ({ apiKey: "k" }),
                buildClient: () => client as unknown as ClockifyClient,
            });
            return program;
        };
        await build().parseAsync([
            "node", "clk115", "--json", "shared-reports", "view", "sr-1", "--time-view-mode", "AGGREGATED_TIME_VIEW",
        ]);
        expect(calls[0]).toEqual({ sharedReportId: "sr-1", exportType: "JSON_V1", timeViewMode: "AGGREGATED_TIME_VIEW" });
        await expect(
            build().parseAsync(["node", "clk115", "--json", "shared-reports", "view", "sr-1", "--time-view-mode", "x"]),
        ).rejects.toThrow(/Unknown --time-view-mode "x"/);
        expect(calls).toHaveLength(1);
    });

    it("shared-reports list flattens the envelope to rows", async () => {
        const client = {
            sharedReports: {
                list: async () => ({
                    count: 2,
                    reports: [
                        {
                            id: "sr-1",
                            name: "Q3",
                            type: "SUMMARY",
                            isPublic: true,
                            link: "https://x.test/r",
                        },
                        {},
                    ],
                }),
            },
        };
        await makeProgram(
            registerSharedReportsCommand,
            client as unknown as ClockifyClient,
        ).parseAsync(["node", "clk115", "--json", "shared-reports", "list"]);
        const rows = lastJson() as Array<Record<string, unknown>>;
        expect(rows).toHaveLength(2);
        expect(rows[0]).toMatchObject({
            id: "sr-1",
            name: "Q3",
            isPublic: true,
            link: "https://x.test/r",
        });
        expect(rows[1]).toMatchObject({ id: "", name: "", type: "", isPublic: false, link: "" });
    });

    it("shared-reports list reads the live isPublic key, never a `public` alias", async () => {
        // Live audit 2026-11-15: every GET /shared-reports row carries `isPublic`
        // and none carries `public` (unlike project write responses).
        const client = {
            sharedReports: {
                list: async () => ({
                    count: 2,
                    reports: [
                        { id: "sr-1", isPublic: false, public: true },
                        { id: "sr-2", isPublic: true },
                    ],
                }),
            },
        };
        await makeProgram(
            registerSharedReportsCommand,
            client as unknown as ClockifyClient,
        ).parseAsync(["node", "clk115", "--json", "shared-reports", "list"]);
        const rows = lastJson() as Array<Record<string, unknown>>;
        expect(rows.map((row) => row.isPublic)).toEqual([false, true]);
        expect(rows[0]).not.toHaveProperty("public");
    });

    it("tags list applies filters and archived flag", async () => {
        const calls: Record<string, unknown>[] = [];
        const client = {
            tags: {
                list: async (req: Record<string, unknown>) => {
                    calls.push(req);
                    return [{ id: "t-1", name: "Deep", archived: true }, {}];
                },
            },
        };
        await makeProgram(registerTagsCommand, client as unknown as ClockifyClient).parseAsync([
            "node",
            "clk115",
            "--json",
            "tags",
            "list",
            "--limit",
            "10",
            "--name",
            "Deep",
            "--archived",
        ]);
        expect(calls[0]).toMatchObject({ "page-size": 10, name: "Deep", archived: true });
        const rows = lastJson() as Array<Record<string, unknown>>;
        expect(rows[0]).toMatchObject({ id: "t-1", archived: true });
        expect(rows[1]).toMatchObject({ id: "", name: "", archived: false });
    });

    it("shared-reports view parses JSON bodies and update validates JSON filters", async () => {
        const calls: Record<string, unknown>[] = [];
        const encoder = new TextEncoder();
        const client = {
            sharedReports: {
                view: async (req: Record<string, unknown>) => {
                    calls.push(req);
                    return {
                        arrayBuffer: async () =>
                            encoder.encode(JSON.stringify({ ok: true, rows: [1] })).buffer,
                    };
                },
                update: async (req: Record<string, unknown>) => {
                    calls.push(req);
                    return { id: req.sharedReportId, name: (req.body as { name?: string }).name };
                },
            },
        };
        await makeProgram(
            registerSharedReportsCommand,
            client as unknown as ClockifyClient,
        ).parseAsync([
            "node",
            "clk115",
            "--json",
            "shared-reports",
            "view",
            "sr-1",
            "--export-type",
            "json",
        ]);
        expect(calls[0]).toMatchObject({ sharedReportId: "sr-1", exportType: "JSON" });
        expect(lastJson()).toMatchObject({ ok: true });

        await makeProgram(
            registerSharedReportsCommand,
            client as unknown as ClockifyClient,
        ).parseAsync([
            "node",
            "clk115",
            "--json",
            "shared-reports",
            "update",
            "sr-1",
            "--name",
            "Public",
            "--type",
            "summary",
            "--filter",
            VALID_SHARED_REPORT_FILTER,
            "--public",
        ]);
        expect(calls[1]!.body).toMatchObject({
            name: "Public",
            type: "SUMMARY",
            isPublic: true,
        });
        expect(calls[1]!.body).not.toHaveProperty("public");
        expect((lastJson() as Record<string, unknown>).action).toBe("shared-reports.update");
    });

    it("shared-reports view rejects an unknown --export-type before any wire call", async () => {
        const calls: Record<string, unknown>[] = [];
        const client = {
            sharedReports: {
                view: async (req: Record<string, unknown>) => {
                    calls.push(req);
                    return { arrayBuffer: async () => new ArrayBuffer(0) };
                },
            },
        };
        await expect(
            makeProgram(
                registerSharedReportsCommand,
                client as unknown as ClockifyClient,
            ).parseAsync([
                "node",
                "clk115",
                "--json",
                "shared-reports",
                "view",
                "sr-1",
                "--export-type",
                "yaml",
            ]),
        ).rejects.toThrow(/Unknown --export-type/);
        expect(calls).toHaveLength(0);
    });

    it("shared-reports view preserves CSV text and create rejects invalid filters", async () => {
        const calls: Record<string, unknown>[] = [];
        const encoder = new TextEncoder();
        const client = {
            sharedReports: {
                view: async (req: Record<string, unknown>) => {
                    calls.push(req);
                    return {
                        arrayBuffer: async () => encoder.encode("project,hours\nSDK,8").buffer,
                    };
                },
                create: async () => ({ id: "unused" }),
            },
        };
        await makeProgram(
            registerSharedReportsCommand,
            client as unknown as ClockifyClient,
        ).parseAsync([
            "node",
            "clk115",
            "--json",
            "shared-reports",
            "view",
            "sr-2",
            "--export-type",
            "csv",
        ]);
        expect(calls).toEqual([{ sharedReportId: "sr-2", exportType: "CSV" }]);
        expect(lastJson()).toEqual({ body: "project,hours\nSDK,8" });

        await expect(
            makeProgram(
                registerSharedReportsCommand,
                client as unknown as ClockifyClient,
            ).parseAsync([
                "node",
                "clk115",
                "shared-reports",
                "create",
                "--name",
                "Bad",
                "--type",
                "summary",
                "--filter",
                "[]",
            ]),
        ).rejects.toThrow(/--filter must be a JSON object/);
    });

    it("shared-reports view handles an empty response body", async () => {
        const client = {
            sharedReports: {
                view: async () => ({
                    arrayBuffer: async () => new ArrayBuffer(0),
                }),
            },
        };
        await makeProgram(
            registerSharedReportsCommand,
            client as unknown as ClockifyClient,
        ).parseAsync(["node", "clk115", "--json", "shared-reports", "view", "sr-empty"]);
        expect(lastJson()).toEqual({ body: "" });
    });

    it.each(["xlsx", "pdf"])(
        "shared-reports view rejects %s before any network call",
        async (exportType) => {
            const calls: Record<string, unknown>[] = [];
            const client = {
                sharedReports: {
                    view: async (req: Record<string, unknown>) => {
                        calls.push(req);
                        return { arrayBuffer: async () => new ArrayBuffer(0) };
                    },
                },
            };

            await expect(
                makeProgram(
                    registerSharedReportsCommand,
                    client as unknown as ClockifyClient,
                ).parseAsync([
                    "node",
                    "clk115",
                    "--json",
                    "shared-reports",
                    "view",
                    "sr-binary",
                    "--export-type",
                    exportType,
                ]),
            ).rejects.toThrow(/cannot stream binary output to a file/);
            expect(calls).toHaveLength(0);
        },
    );

    it("shared-reports create accepts valid filters and rejects unknown types", async () => {
        const calls: Record<string, unknown>[] = [];
        const client = {
            sharedReports: {
                create: async (req: Record<string, unknown>) => {
                    calls.push(req);
                    return { id: "sr-3", name: (req.body as { name?: string }).name };
                },
            },
        };
        await makeProgram(
            registerSharedReportsCommand,
            client as unknown as ClockifyClient,
        ).parseAsync([
            "node",
            "clk115",
            "--json",
            "shared-reports",
            "create",
            "--name",
            "Visible",
            "--type",
            "weekly",
            "--filter",
            VALID_SHARED_REPORT_FILTER,
        ]);
        expect(calls[0]!.body).toMatchObject({ name: "Visible", type: "WEEKLY" });
        expect(calls[0]!.body).not.toHaveProperty("public");

        await expect(
            makeProgram(
                registerSharedReportsCommand,
                client as unknown as ClockifyClient,
            ).parseAsync([
                "node",
                "clk115",
                "shared-reports",
                "create",
                "--name",
                "Bad",
                "--type",
                "not-real",
                "--filter",
                "{}",
            ]),
        ).rejects.toThrow(/Unknown --type/);
    });

    it("shared-reports create accepts the wire-union type KIOSK_PIN_LIST", async () => {
        const calls: Record<string, unknown>[] = [];
        const client = {
            sharedReports: {
                create: async (req: Record<string, unknown>) => {
                    calls.push(req);
                    return { id: "sr-4", name: (req.body as { name?: string }).name };
                },
            },
        };
        await makeProgram(
            registerSharedReportsCommand,
            client as unknown as ClockifyClient,
        ).parseAsync([
            "node",
            "clk115",
            "--json",
            "shared-reports",
            "create",
            "--name",
            "Kiosk",
            "--type",
            "kiosk_pin_list",
            "--filter",
            VALID_SHARED_REPORT_FILTER,
        ]);
        expect(calls[0]!.body).toMatchObject({ name: "Kiosk", type: "KIOSK_PIN_LIST" });
    });
});
