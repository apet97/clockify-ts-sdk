import type { McpServer } from "@modelcontextprotocol/server";

import type { Context } from "../../client.js";

import { registerInvoiceDocumentTools } from "./invoices.js";
import { registerInvoiceItemTools } from "./items.js";
import { registerInvoicePaymentTools } from "./payments.js";

export function registerInvoicesTools(server: McpServer, ctx: Context): void {
    registerInvoiceDocumentTools(server, ctx);
    registerInvoiceItemTools(server, ctx);
    registerInvoicePaymentTools(server, ctx);
}
