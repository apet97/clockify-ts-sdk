import { expect, it } from "vitest";

import { session } from "./twin-session.js";

const entry = { start: "2026-12-16T09:00:00Z", end: "2026-12-16T10:00:00Z", description: "x" };

it.each(["clockify_log_work", "clockify_entries_log"])("%s names the tool that can log time with a required custom field", async (name) => {
    const { call, write, twin } = await session({ plan: "PRO", scenarios: ["required-custom-fields"] });
    const refused = await call(name, entry);
    expect(refused.isError).toBe(true);
    const [, customFieldId] = /customFieldId (\w+)/.exec(refused.text) ?? [];
    const [tool] = /clockify_api_\w+/.exec(refused.text) ?? [];

    const created = await write(String(tool), { path: { userId: twin.userId }, body: { ...entry, customFields: [{ customFieldId, value: "a", sourceType: "WORKSPACE" }] } });
    expect(created).toMatchObject({ description: "x", customFieldValues: [{ customFieldId, value: "a" }] });
});
