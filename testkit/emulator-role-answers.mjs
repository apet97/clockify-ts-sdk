// The recorded answers to a role, as the twin uses them. The source of an answer is a request that Clockify accepted, and is missing where
// none was recorded. The source of a denial is a refused one.
import { createRoleLookup } from "./emulator-role-lookup.generated.mjs";
import { PRESUMED, ROLE_DATA, TEAM_UNRECORDED } from "./emulator-roles.generated.mjs";

const recorded = createRoleLookup(ROLE_DATA, { source: "accepted" });
export const roleOperationId = recorded.operationId;
/** Without a role, the answer is "unknown". */
export const measuredRoleAnswer = (operationId, role = "", settings = {}) => recorded.answer(operationId, role, settings);
/** Whether the refusal of this role is a conclusion for the caller's own record ("own") or for a project that the caller manages ("managed"): the recordings have it only for others. */
export const presumesRefusal = (operationId, role, target) => String(role).split("+").some((name) => PRESUMED[target][operationId]?.includes(name));
/** Whether no recording has this request of a team manager about a person of the own team. */
export const teamUnrecorded = (operationId) => TEAM_UNRECORDED.includes(operationId);
