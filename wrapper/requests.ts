import type { ClockifyApi } from "./index.js";

export type { ClockifyApi };
export { AUDIT_LOG_ACTIONS } from "./src/api/types/AuditLogAction.js";
export type { AuditLogAction } from "./src/api/types/AuditLogAction.js";

export type ClockifyRequestBody<T extends object> = T extends { body: infer Body } ? Body : never;
