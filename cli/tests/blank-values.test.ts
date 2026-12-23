import { describe, expect, it } from "vitest";

import { twinCli } from "./twin-cli.js";

// A script that runs `clk115 --workspace "$SANDBOX" …` while the variable is unset gives an empty value.

describe("an option with an empty value", () => {
    it.each([
        ["--workspace", ""],
        ["--workspace", "  "],
        ["--base-url", ""],
        ["--region", ""],
        ["--subdomain", ""],
    ])("%s %j stops the command before it writes to the default workspace", async (flag, value) => {
        const { twin, cli } = twinCli();
        const before = twin.state.tags.length;

        const { code, err } = await cli(flag, value, "tags", "create", "focus", "--json");

        expect(code).toBe(2);
        expect(JSON.parse(err)).toMatchObject({ ok: false, code: "invalid_request", error: expect.stringContaining(flag) as string });
        expect(twin.state.tags).toHaveLength(before);
    });

    it.each([
        ["log", "1h", "Copy", "--project", ""],
        ["log", "1h", "Copy", "--tag", ""],
        ["projects", "create", "Website", "--client", ""],
        ["timeoff", "list", "--user", ""],
        ["projects", "list", "--client", ""],
        ["reports", "summary", "--client", ""],
        ["users", "list", "--email", ""],
        ["tags", "update", "000000000000000000000c01", "--archived", "--name", ""],
        ["webhooks", "create", "--name", "h", "--url", "https://example.com/h", "--event", "NEW_TAG", "--trigger-source", ""],
    ])("%s %s … refuses it too, and does not act as if the option was left out (case %#)", async (...args) => {
        const { twin, cli } = twinCli();
        const before = JSON.stringify(twin.state);

        expect(await cli(...args)).toMatchObject({ code: 2, out: "" });
        expect(JSON.stringify(twin.state)).toBe(before);
    });

    it("is a value for a note, and for the lists of a shared report", async () => {
        const { cli } = twinCli();

        expect(await cli("clients", "create", "Acme", "--note", "", "--json")).toMatchObject({ code: 0 });
        const created = await cli("shared-reports", "create", "--name", "Totals", "--type", "SUMMARY", "--json", "--filter",
            JSON.stringify({ dateRangeStart: "2026-11-01T00:00:00Z", dateRangeEnd: "2026-11-30T23:59:59Z", exportType: "JSON", summaryFilter: { groups: ["PROJECT"] } }));
        const { id } = JSON.parse(created.out) as { id: string };
        expect(await cli("shared-reports", "update", id, "--visible-to-users", "", "--visible-to-user-groups", "")).toMatchObject({ code: 0 });
    });
});

describe("a bad value before --json", () => {
    it.each([
        [["tags", "list", "--fields", "", "--json"]],
        [["--profile", "my work", "tags", "list", "--json"]],
        [["--profile", "", "--output", "ndjson", "doctor"]],
        [["--profile", "", "--output=json", "doctor"]],
        [["--profile", "", "--compact", "doctor"]],
        [["tags", "list", "--output", "xml", "--json"]],
    ])("still answers in JSON: %j", async (args) => {
        const { code, err } = await twinCli().cli(...args);

        expect(code).toBe(2);
        expect(JSON.parse(err)).toMatchObject({ ok: false, code: "invalid_request" });
    });

    it("leaves the text form to a person", async () => {
        const { code, err } = await twinCli().cli("tags", "list", "--fields", "");

        expect(code).toBe(2);
        expect(err).toMatch(/^ERR /);
    });
});
