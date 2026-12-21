#!/usr/bin/env node
// Repeats the input-limit cases that break more than one rule at once five times each with the owner key, since
// Clockify names one of the violations at random, and re-sends a user custom-field value of 3001 characters with the
// owner and admin keys on the same field and user. Usage as input-limits-probe.mjs, plus CLOCKIFY_ADMIN_API_KEY.
// The run's admin row is kept in its own recording (input-limits-repeats-admin.json), since a measured recording holds
// one key's rows; the owner rows are input-limits-repeats.json.
import { openRun, sized } from "./input-limits-probe.mjs";

async function main() {
    const run = await openRun();
    const { call, me, mark } = run, name = (w) => `${mark}-${w}`;
    const made = {};
    try {
        const C = (await call("fx.client", "postWorkspacesWorkspaceIdClients", "POST", "/clients", "/clients", { name: name("cl") })).data.id; made.client = C;
        const P = (await call("fx.project", "createProject", "POST", "/projects", "/projects", { name: name("prj"), isPublic: false, clientId: C })).data.id; made.project = P;
        const F = (await call("fx.field", "createWorkspaceCustomField", "POST", "/custom-fields", "/custom-fields", { name: name("ufld"), type: "TXT", entityType: "USER", status: "VISIBLE" })).data.id; made.field = F;
        for (let i = 0; i < 5; i++) {
            await call(`invoice.number-empty.${i}`, "addInvoice", "POST", "/invoices", "/invoices",
                { clientId: C, currency: "USD", number: "", issuedDate: "2024-02-01T00:00:00Z", dueDate: "2024-02-28T00:00:00Z" }, "number-empty");
            await call(`entry.date-only.${i}`, "postWorkspacesWorkspaceIdTimeEntries", "POST", "/time-entries", "/time-entries",
                { projectId: P, start: "2024-03-15", end: "2024-03-15", description: name("e") }, "date-only");
            await call(`invoice.date-only.${i}`, "addInvoice", "POST", "/invoices", "/invoices",
                { clientId: C, currency: "USD", number: name("invd" + i), issuedDate: "2024-03-01", dueDate: "2024-03-31" }, "date-only");
        }
        await call("field.user-value-3001.owner", "updateUserCustomFieldValue", "PUT", "/users/{userId}/custom-field/{customFieldId}/value", `/users/${me.id}/custom-field/${F}/value`, { value: sized(mark, 3001) }, "value-length-3001");
        const admin = await openRun({ key: process.env.CLOCKIFY_ADMIN_API_KEY, out: "/dev/null", role: "admin" });
        const a = await admin.call("field.user-value-3001.admin", "updateUserCustomFieldValue", "PUT", "/users/{userId}/custom-field/{customFieldId}/value", `/users/${me.id}/custom-field/${F}/value`, { value: sized(mark, 3001) }, "value-length-3001");
        run.rows.push({ ...admin.rows.at(-1), role: "admin" });
        void a;
        await call("field.user-value-clear", "updateUserCustomFieldValue", "PUT", "/users/{userId}/custom-field/{customFieldId}/value", `/users/${me.id}/custom-field/${F}/value`, { value: "" });
    } finally {
        if (made.field) {
            await call("cleanup.field-inactive", "updateWorkspaceCustomField", "PUT", "/custom-fields/{customFieldId}", `/custom-fields/${made.field}`, { name: mark + "-gone", type: "TXT", status: "INACTIVE" });
            await call("cleanup.field", "deleteWorkspaceCustomField", "DELETE", "/custom-fields/{customFieldId}", `/custom-fields/${made.field}`);
        }
        if (made.project) {
            await call("cleanup.project-archive", "updateProject", "PUT", "/projects/{projectId}", `/projects/${made.project}`, { archived: true });
            await call("cleanup.project", "deleteProject", "DELETE", "/projects/{projectId}", `/projects/${made.project}`);
        }
        if (made.client) {
            await call("cleanup.client-archive", "putWorkspacesWorkspaceIdClientsClientId", "PUT", "/clients/{clientId}", `/clients/${made.client}`, { name: mark + "-gone", archived: true });
            await call("cleanup.client", "deleteWorkspacesWorkspaceIdClientsClientId", "DELETE", "/clients/{clientId}", `/clients/${made.client}`);
        }
        await run.finish("Input-limit cases that break more than one rule, five times each with the owner key, and a 3001-character user " +
            "custom-field value with the owner and admin keys on one field and user (developer workspace). Every record made was removed.",
        "scripts/live/input-limits-repeats-probe.mjs");
    }
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
