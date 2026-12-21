import { type ClockifyApi } from "@apet97/clockify115-sdk/requests";
import { tagUpdate, type TagUpdateBody } from "@apet97/clockify115-sdk/updates";
import type { Command } from "commander";

import { UsageError } from "../failure.js";
import { printObject, printRecords } from "../output.js";
import { guardedWrite } from "../write-outcome.js";

import { clampPageSize, DEFAULT_PAGE_LIMIT, PAGE_LIMIT_HELP, parseIntArg, printDeleted, printWrote, resolveContext } from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import type { Registrar } from "./types.js";

export const registerTagsCommand: Registrar = (program, services) => {
    const tags = program.command("tags").description("Manage tags.");

    leafCommand(tags, "list", "read")
        .description("List tags in the workspace.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 tags list\n" +
                "  $ clk115 tags list --name urgent --archived\n",
        )
        .option("--limit <n>", PAGE_LIMIT_HELP, parseIntArg, DEFAULT_PAGE_LIMIT)
        .option("--page <n>", "Page number.", parseIntArg, 1)
        .option("--name <text>", "Filter by tag name substring.")
        .option("--archived", "Show only archived tags (default lists both archived and active).", false)
        .action(async function (this: Command, opts) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            const req: ClockifyApi.ListTagsRequest = {
                workspaceId,
                page: opts.page,
                "page-size": clampPageSize(opts.limit),
            };
            if (opts.name) req.name = opts.name;
            if (opts.archived) req.archived = true;
            const items = await client.tags.list(req);
            const rows = items.map(({ id, name, archived }: { id?: string; name?: string; archived?: boolean }) => ({
                id: id ?? "",
                name: name ?? "",
                archived: archived === true,
            }));
            printRecords(rows, output);
        });

    leafCommand(tags, "create", "write")
        .argument("<name>", "Tag name.")
        .description("Create a tag in the workspace.")
        .addHelpText("after", "\nExamples:\n" + "  $ clk115 tags create urgent\n")
        .action(async function (this: Command, name: string) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            const req: ClockifyApi.TagCreate = { workspaceId, body: { name } };
            const created: {
                id?: string;
                name?: string;
            } = await guardedWrite(this, client, "tags.create", req, (request) => client.tags.create(request));
            const data = { id: created.id ?? "", name: created.name ?? "" };
            printWrote(output, {
                action: "tags.create",
                entity: "tag",
                verb: "created",
                ids: { tagId: data.id },
                data,
                ref: { id: data.id, name: data.name },
                next: [
                    { command: `clk115 tags get ${data.id} --json`, reason: "Verify the tag." },
                ],
            });
        });

    leafCommand(tags, "get", "read")
        .argument("<id>", "Tag ID.")
        .description("Get one tag by ID.")
        .addHelpText("after", "\nExamples:\n" + "  $ clk115 tags get tag_123\n")
        .action(async function (this: Command, id: string) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            const tag = await client.tags.get({ workspaceId, tagId: id });
            printObject(tag, output);
        });

    leafCommand(tags, "update", "write")
        .argument("<id>", "Tag ID.")
        .option("--name <text>", "New tag name.")
        .option("--archived", "Archive the tag.")
        .option("--no-archived", "Unarchive the tag.")
        .description("Update a tag by ID.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 tags update tag_123 --name focus\n" +
                "  $ clk115 tags update tag_123 --archived\n",
        )
        .action(async function (this: Command, id: string, opts) {
            if (!opts.name && opts.archived === undefined) {
                throw new UsageError("tags.update needs a change: provide at least one tag field.");
            }
            const { client, workspaceId, output } = await resolveContext(this, services);
            const patch: Partial<TagUpdateBody> = { name: opts.name || undefined, archived: opts.archived };
            const complete = patch.name !== undefined && patch.archived !== undefined;
            const current = complete ? {} : await client.tags.get({ workspaceId, tagId: id });
            const body = tagUpdate.body(current, patch);
            const req: ClockifyApi.UpdateTagsRequest = { workspaceId, tagId: id, body };
            const updated: { id?: string; name?: string } = await guardedWrite(this, client, "tags.update", req, (request) => client.tags.update(request));
            const data = { id: updated.id ?? id, name: updated.name ?? "" };
            printWrote(output, {
                action: "tags.update",
                entity: "tag",
                verb: "updated",
                ids: { tagId: data.id },
                data,
                ref: { id: data.id, name: data.name },
                next: [{ command: `clk115 tags get ${data.id} --json`, reason: "Verify the update." }],
            });
        });

    leafCommand(tags, "delete", "destructive")
        .argument("<id>", "Tag ID.")
        .description("Delete a tag by ID.")
        .addHelpText("after", "\nExamples:\n" + "  $ clk115 tags delete tag_123\n")
        .action(async function (this: Command, id: string) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            await guardedWrite(this, client, "tags.delete", { workspaceId, tagId: id }, (request) => client.tags.delete(request));
            printDeleted(output, {
                action: "tags.delete",
                entity: "tag",
                id,
                ids: { tagId: id },
                list: "tags list",
            });
        });
};
