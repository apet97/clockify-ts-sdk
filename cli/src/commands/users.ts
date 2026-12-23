import { DAYS_OF_WEEK, type ClockifyApi, type ClockifyRequestBody } from "@apet97/clockify115-sdk/requests";
import type { Command } from "commander";

import { UsageError } from "../failure.js";
import { printObject } from "../output.js";
import { printReceipt } from "../receipt.js";
import { dispatchedWrite } from "../write-outcome.js";

import { clampPageSize, DEFAULT_PAGE_LIMIT, PAGE_LIMIT_HELP, parseIntArg, printPage, printWrote, resolveBaseContext, resolveContext } from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import type { Registrar } from "./types.js";

function requireUserDay(value: unknown, message: string): ClockifyApi.UsersDayOfWeek {
    const day = String(value).toUpperCase();
    if (!(DAYS_OF_WEEK as readonly string[]).includes(day)) {
        throw new UsageError(message);
    }
    return day as ClockifyApi.UsersDayOfWeek;
}

export const registerUsersCommand: Registrar = (program, services) => {
    const users = program.command("users").description("Inspect workspace users.");

    leafCommand(users, "me", "read")
        .description("Show the current authenticated user (the API-key owner).")
        .addHelpText("after", "\nExamples:\n" + "  $ clk115 users me\n")
        .action(async function (this: Command) {
            const { client, output } = await resolveBaseContext(this, services);
            const me = await client.users.getCurrentUser();
            printObject(me, output);
        });

    leafCommand(users, "list", "read")
        .description("List members of the workspace.")
        .addHelpText(
            "after",
            "\nExamples:\n" + "  $ clk115 users list\n" + "  $ clk115 users list --email jane@example.com\n",
        )
        .option("--limit <n>", PAGE_LIMIT_HELP, parseIntArg, DEFAULT_PAGE_LIMIT)
        .option("--page <n>", "Page number.", parseIntArg, 1)
        .option("--name <text>", "Filter by name substring.")
        .option("--email <text>", "Filter by email substring.")
        .action(async function (this: Command, opts) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            const req: ClockifyApi.ListUsersRequest = {
                workspaceId,
                page: opts.page,
                "page-size": clampPageSize(opts.limit),
                "include-roles": false,
            };
            if (opts.name) req.name = opts.name;
            if (opts.email) req.email = opts.email;
            const items = await client.users.list(req);
            const rows = items.map(({ id, name, email, status }: { id?: string; name?: string; email?: string; status?: string }) => ({
                id: id ?? "",
                name: name ?? "",
                email: email ?? "",
                status: status ?? "",
            }));
            printPage(rows, { page: opts.page, size: clampPageSize(opts.limit), noun: "users" }, output);
        });

    leafCommand(users, "invite", "write")
        .argument("<email>", "Email address of the user to invite.")
        .option("--no-send-email", "Do not send the invitation email.")
        .description("Invite (add) a user to the workspace by email.")
        .addHelpText("after", "\nExamples:\n" + "  $ clk115 users invite jane@example.com\n")
        .action(async function (this: Command, email: string, opts) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            const sendEmail = opts.sendEmail !== false;
            await dispatchedWrite(this, () => client.workspaces.addUser({
                workspaceId,
                "send-email": sendEmail ? "true" as const : "false" as const,
                email,
            }));
            printReceipt(
                {
                    ok: true,
                    action: "users.invite",
                    entity: "workspace_member",
                    ids: { workspaceId },
                    data: { email, sendEmail, message: `invited ${email}` },
                    changed: {
                        created: [
                            { type: "workspace_member", id: "", name: email },
                        ],
                    },
                    next: [
                        {
                            command: "clk115 users list --json",
                            reason: "Verify the member appears.",
                        },
                    ],
                },
                output,
            );
        });

    leafCommand(users, "update-profile", "write")
        .argument("<userId>", "User ID whose member profile to update.")
        .option("--name <text>", "Display name. Clockify's API document allows it for limited users only.")
        .option("--image-url <url>", "Profile image URL (limited users only, as the name).")
        .option("--remove-image", "Remove the profile image (limited users only, as the name).")
        .option("--week-start <day>", "Week start day: MONDAY, TUESDAY, ... SUNDAY.")
        .option("--work-capacity <iso>", "Daily work capacity, ISO-8601 duration (e.g. PT8H).")
        .option(
            "--working-days <days...>",
            "Working days: MONDAY, TUESDAY, ... SUNDAY (space-separated).",
        )
        .description(
            "Update one user's member profile (name, image, week start, work capacity, working days).",
        )
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 users update-profile user_123 --week-start MONDAY --work-capacity PT8H\n",
        )
        .action(async function (this: Command, userId: string, opts) {
            const hasChanges =
                opts.name !== undefined ||
                opts.imageUrl !== undefined ||
                opts.removeImage === true ||
                opts.weekStart !== undefined ||
                opts.workCapacity !== undefined ||
                (Array.isArray(opts.workingDays) && opts.workingDays.length > 0);
            if (!hasChanges) {
                throw new UsageError(
                    "users.update-profile needs a change: provide at least one profile field.",
                );
            }
            const { client, workspaceId, output } = await resolveContext(this, services);
            const body: ClockifyRequestBody<ClockifyApi.UpdateMemberProfilesRequest> = {};
            if (opts.name !== undefined) body.name = opts.name;
            if (opts.imageUrl !== undefined) body.imageUrl = opts.imageUrl;
            if (opts.removeImage) body.removeProfileImage = true;
            if (opts.weekStart !== undefined) {
                body.weekStart = requireUserDay(
                    opts.weekStart,
                    `--week-start must be one of: ${DAYS_OF_WEEK.join(", ")}.`,
                );
            }
            if (opts.workCapacity !== undefined) body.workCapacity = opts.workCapacity;
            if (Array.isArray(opts.workingDays) && opts.workingDays.length > 0) {
                const days: ClockifyApi.UsersDayOfWeek[] = [];
                for (const raw of opts.workingDays) {
                    days.push(
                        requireUserDay(
                            raw,
                            `--working-days entries must be one of: ${DAYS_OF_WEEK.join(", ")}.`,
                        ),
                    );
                }
                body.workingDays = days;
            }
            const updated = (await dispatchedWrite(this, () => client.memberProfiles.update({ workspaceId, userId, body }))) as {
                id?: string;
            };
            printWrote(output, {
                action: "users.update-profile",
                entity: "member_profile",
                verb: "updated",
                ids: { workspaceId, userId },
                data: {
                    id: updated.id ?? userId,
                    userId,
                    message: `updated profile for ${userId}`,
                },
                ref: { id: userId },
                next: [
                    { command: "clk115 users list --json", reason: "Verify the member list." },
                ],
            });
        });
};
