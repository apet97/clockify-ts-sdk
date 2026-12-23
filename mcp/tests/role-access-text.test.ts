import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Context } from "../src/client.js";
import { buildServer } from "../src/server.js";

const FINANCIAL = [
    "clockify_invoice_client_work",
    "clockify_invoices_create",
    "clockify_invoices_delete",
    "clockify_invoices_get",
    "clockify_invoices_import_time",
    "clockify_invoices_info",
    "clockify_invoices_items_add",
    "clockify_invoices_items_delete",
    "clockify_invoices_items_list",
    "clockify_invoices_list",
    "clockify_invoices_payments_create",
    "clockify_invoices_payments_delete",
    "clockify_invoices_payments_list",
    "clockify_invoices_update",
    "clockify_invoices_update_status",
];
const ADMIN_ONLY = [
    "clockify_entity_changes_list",
    "clockify_setup_webhook",
    "clockify_webhooks_create",
    "clockify_webhooks_delete",
    "clockify_webhooks_delivery_diagnose",
    "clockify_webhooks_get",
    "clockify_webhooks_list",
    "clockify_webhooks_update",
];

let client: Client;
let close: () => Promise<void>;
const descriptions = new Map<string, string>();
let guide = "";

beforeAll(async () => {
    const ctx = { workspaceId: "5f0000000000000000000001", client: {}, currentUserId: async () => "5f0000000000000000000002" } as unknown as Context;
    const server = buildServer(ctx, { statelessToolGroups: "all" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    client = new Client({ name: "role-text-test", version: "0.0.0" });
    await client.connect(clientTransport);
    close = async () => {
        await client.close();
        await server.close();
    };
    let cursor: string | undefined;
    do {
        const page = await client.listTools(cursor ? { cursor } : {});
        for (const tool of page.tools) descriptions.set(tool.name, tool.description ?? "");
        cursor = page.nextCursor;
    } while (cursor);
    const read = await client.readResource({ uri: "clockify://guide/which-tool" });
    guide = (read.contents[0] as { text?: string }).text ?? "";
});

afterAll(async () => {
    await close();
});

describe("what the tool list tells a role before it calls anything", () => {
    it.each(ADMIN_ONLY)("%s says at the start of its description that it is for admins", (name) => {
        expect(descriptions.get(name)).toMatch(/^Admins only\. /);
    });

    it.each(FINANCIAL)("%s names the financial permission an additional role can grant", (name) => {
        expect(descriptions.get(name)).toMatch(/^Requires invoice management access\. /);
    });

    it("explains the scope of private sharing without promising a public link", () => {
        expect(descriptions.get("clockify_shared_reports_create")).toContain("Private sharing depends on rate visibility");
    });

    it("marks no other tool that way", () => {
        const marked = [...descriptions].filter(([, description]) => description.startsWith("Admins only.")).map(([name]) => name);
        expect(marked.sort()).toEqual(ADMIN_ONLY);
    });

    it("clockify_status says that it returns the role, its limits and the current time", () => {
        const description = descriptions.get("clockify_status");
        expect(description).toContain("their role and its limits");
        expect(description).toContain("the current time");
    });

    it("clockify_stop_work says that it sets the fields it is given before it stops", () => {
        expect(descriptions.get("clockify_stop_work")).toContain("after setting any fields given");
    });
});

describe("what the which-tool guide tells a role", () => {
    it("has a section on roles that starts at clockify_status", () => {
        const section = guide.slice(guide.indexOf("\nRoles\n"));
        expect(guide).toContain("\nRoles\n");
        expect(section).toContain("clockify_status reports your role");
        expect(section).toContain("the recovery hint names the web-app switch and who can change it");
        expect(section).toContain("role_access_restricted means that your role cannot make this write, or that a name could not be looked up: for a name, pass the ID");
    });

    it("sends a week to approval through the week review", () => {
        expect(guide).toContain('"submit my week for approval" -> clockify_review_week, then the clockify_approvals_submit step it offers');
    });

    it("distinguishes invoice access from webhook administration and conditional creation", () => {
        expect(guide).toContain("clockify_invoice_client_work (requires invoice management access,");
        expect(guide).toContain("clockify_setup_webhook (owners and admins only)");
        expect(guide).toContain("clockify_create_work_package (a workspace switch can close this to a role)");
    });
});
