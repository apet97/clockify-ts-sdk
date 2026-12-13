import { seedWorkspace, type SeedWorkspaceOptions } from "../index.mjs";

for (const lockSchedule of [
    "fixed", "weekly", "monthly", "older-than-months", "older-than-weeks", "older-than-days",
] as const satisfies readonly SeedWorkspaceOptions["lockSchedule"][]) {
    seedWorkspace({ role: "member", scenarios: ["locked"], lockSchedule });
}
// @ts-expect-error Unobserved schedules cannot be selected.
seedWorkspace({ scenarios: ["locked"], lockSchedule: "daily" });
