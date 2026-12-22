import { describe, expect, it } from "vitest";

import {
    archiveThenDeleteClient,
    archiveThenDeleteProject,
    ensureClient,
    ensureProject,
    ensureTag,
    type NamedRecord,
} from "../ensure.js";
import {
    BadRequestError,
    classifyWriteOutcome,
    InternalServerError,
    PartialOperationError,
    RateLimitError,
} from "../errors.js";
import { resendRefusedWrite, runWrite } from "../write-outcome.js";

const tags: NamedRecord[] = [
    { id: "tag_1", name: "Billable" },
    { id: "tag_2", name: "Internal", archived: true },
];

describe("ensureTag", () => {
    it("coalesces concurrent calls sharing a scopeKey, then clears the completed flight", async () => {
        let creates = 0;
        const options = {
            name: "Concurrent",
            scopeKey: "workspace-1:tag:concurrent",
            list: async () => [],
            create: async (name: string) => {
                creates += 1;
                await Promise.resolve();
                return { id: `tag-new-${creates}`, name };
            },
        };
        const [first, second] = await Promise.all([ensureTag(options), ensureTag(options)]);
        expect(creates).toBe(1);
        expect(second).toEqual({ ...first, created: false });
        await expect(ensureTag(options)).resolves.toMatchObject({ id: "tag-new-2", created: true });
        expect(creates).toBe(2);
    });

    it("does NOT coalesce concurrent calls sharing a scopeKey but with different names", async () => {
        let creates = 0;
        const list = async () => [];
        const create = async (name: string) => {
            creates += 1;
            await Promise.resolve();
            return { id: `tag-${creates}`, name };
        };
        const [alpha, beta] = await Promise.all([
            ensureTag({ name: "Alpha", scopeKey: "shared", list, create }),
            ensureTag({ name: "Beta", scopeKey: "shared", list, create }),
        ]);
        expect(creates).toBe(2);
        expect(alpha.entity.name).toBe("Alpha");
        expect(beta.entity.name).toBe("Beta");
    });

    it("finds the record of a create that Clockify refused as a duplicate, when the name has two spaces", async () => {
        const rows: NamedRecord[] = [];
        const list = async () => [...rows];
        const create = async () => {
            rows.push({ id: "tag-1", name: "Field work" });
            throw new BadRequestError({ message: "Tag with name 'Field work' already exists", code: 501 });
        };
        await expect(ensureTag({ name: "Field  work", list, create })).resolves.toMatchObject({ id: "tag-1", created: false });
    });

    it("coalesces concurrent calls sharing a scopeKey when the name only differs by case/whitespace", async () => {
        let creates = 0;
        const list = async () => [];
        const create = async (name: string) => {
            creates += 1;
            await Promise.resolve();
            return { id: `client-${creates}`, name };
        };
        const [a, b, c] = await Promise.all([
            ensureClient({ name: "Acme", scopeKey: "shared-client", list, create }),
            ensureClient({ name: " acme ", scopeKey: "shared-client", list, create }),
            ensureClient({ name: "ACME", scopeKey: "shared-client", list, create }),
        ]);
        expect(creates).toBe(1);
        expect(b).toEqual({ ...a, created: false });
        expect(c).toEqual({ ...a, created: false });
    });

    it.each([
        ["NBSP vs plain space", "Acme Corp", "Acme\u00a0Corp"],
        ["NFC vs NFD", "Caf\u00e9", "Cafe\u0301"],
    ])("coalesces concurrent calls whose names differ only by %s (matches matchByName's nameKey)", async (_label, first, second) => {
        let creates = 0;
        const list = async () => [];
        const create = async (name: string) => {
            creates += 1;
            await Promise.resolve();
            return { id: `client-${creates}`, name };
        };
        const [a, b] = await Promise.all([
            ensureClient({ name: first, scopeKey: "unicode-client", list, create }),
            ensureClient({ name: second, scopeKey: "unicode-client", list, create }),
        ]);
        expect(creates).toBe(1);
        expect(b).toEqual({ ...a, created: false });
    });

    it("case-FOLDS the name for coalescing, not case-preserves (toLowerCase, not toUpperCase)", async () => {
        let creates = 0;
        const list = async () => [];
        const create = async (name: string) => {
            creates += 1;
            await Promise.resolve();
            return { id: `tag-${creates}`, name };
        };
        const [upper, eszett] = await Promise.all([
            ensureTag({ name: "STRASSE", scopeKey: "case-fold-direction", list, create }),
            ensureTag({ name: "straße", scopeKey: "case-fold-direction", list, create }),
        ]);
        expect(creates).toBe(2);
        expect(upper.entity.name).toBe("STRASSE");
        expect(eszett.entity.name).toBe("straße");
    });

    it("does NOT coalesce concurrent calls sharing scopeKey+name when includeArchived differs", async () => {
        const archivedTag = { id: "arch-1", name: "Ambiguous", archived: true };
        let creates = 0;
        const list = async () => [archivedTag];
        const create = async (name: string) => {
            creates += 1;
            return { id: `new-${creates}`, name };
        };
        const [withArchived, withoutArchived] = await Promise.all([
            ensureTag({ name: "Ambiguous", scopeKey: "shared-archived-key", includeArchived: true, list, create }),
            ensureTag({ name: "Ambiguous", scopeKey: "shared-archived-key", includeArchived: false, list, create }),
        ]);
        expect(withArchived.created).toBe(false);
        expect(withArchived.entity).toEqual(archivedTag);
        expect(withoutArchived.created).toBe(true);
        expect(creates).toBe(1);
    });

    it("coalesces omitted includeArchived with an explicit includeArchived:false (both mean active-only)", async () => {
        let creates = 0;
        const list = async () => [];
        const create = async (name: string) => {
            creates += 1;
            await Promise.resolve();
            return { id: `omit-vs-false-${creates}`, name };
        };
        const [omitted, explicitFalse] = await Promise.all([
            ensureTag({ name: "OmitVsFalse", scopeKey: "omit-vs-false-key", list, create }),
            ensureTag({ name: "OmitVsFalse", scopeKey: "omit-vs-false-key", includeArchived: false, list, create }),
        ]);
        expect(creates).toBe(1);
        expect(explicitFalse).toEqual({ ...omitted, created: false });
    });

    it("separates the flight key's parts, not just concatenates them", async () => {
        let creates = 0;
        const list = async () => [];
        const create = async (name: string) => {
            creates += 1;
            return { id: `t-${creates}`, name };
        };
        const [a, b] = await Promise.all([
            ensureTag({ name: "tagbc", scopeKey: "a", list, create }),
            ensureTag({ name: "bc", scopeKey: "atag", list, create }),
        ]);
        expect(creates).toBe(2);
        expect(a.entity.name).toBe("tagbc");
        expect(b.entity.name).toBe("bc");
    });

    it("clears a failed single-flight so a later call can retry", async () => {
        let attempts = 0;
        const options = {
            name: "Retry",
            scopeKey: "workspace-1:tag:retry",
            list: async () => {
                attempts += 1;
                if (attempts === 1) throw new Error("temporary list failure");
                return [];
            },
            create: async (name: string) => ({ id: "tag-retry", name }),
        };

        await expect(ensureTag(options)).rejects.toThrow("temporary list failure");
        await expect(ensureTag(options)).resolves.toMatchObject({ id: "tag-retry", created: true });
        expect(attempts).toBe(2);
    });

    it("keeps a flight joinable when its list callback ensured the same name before the flight was stored", async () => {
        let creates = 0;
        const create = async (name: string) => {
            creates += 1;
            return { id: `tag-${creates}`, name };
        };
        const key = { name: "Reentrant", scopeKey: "workspace-1:tag:reentrant" };
        const inner: Promise<unknown>[] = [];
        let releaseOuterList = (): void => undefined;
        const outer = ensureTag({
            ...key,
            create,
            list: () => {
                inner.push(ensureTag({ ...key, create, list: async () => [] }));
                return new Promise<NamedRecord[]>((resolve) => {
                    releaseOuterList = () => resolve([]);
                });
            },
        });
        await Promise.all(inner);
        const joiner = ensureTag({ ...key, create, list: () => Promise.reject(new Error("a joiner does not list")) });
        releaseOuterList();
        const [first, joined] = await Promise.all([outer, joiner]);
        expect(joined).toEqual({ ...first, created: false });
    });
    it("reuses an existing tag by case-insensitive name without creating", async () => {
        let created = 0;
        const result = await ensureTag({
            name: "billable",
            list: async () => tags,
            create: async (name) => {
                created += 1;
                return { id: "tag_new", name };
            },
        });
        expect(result.created).toBe(false);
        expect(result.id).toBe("tag_1");
        expect(created).toBe(0);
    });

    it("creates when no active match exists", async () => {
        const result = await ensureTag({
            name: "Urgent",
            list: async () => tags,
            create: async (name) => ({ id: "tag_new", name }),
        });
        expect(result.created).toBe(true);
        expect(result.entity.name).toBe("Urgent");
        expect(result.id).toBe("tag_new");
    });

    it("does not reuse an archived match unless includeArchived is set", async () => {
        const result = await ensureTag({
            name: "Internal",
            list: async () => tags,
            create: async (name) => ({ id: "tag_new", name }),
        });
        expect(result.created).toBe(true);

        const reused = await ensureTag({
            name: "Internal",
            includeArchived: true,
            list: async () => tags,
            create: async (name) => ({ id: "tag_new", name }),
        });
        expect(reused.created).toBe(false);
        expect(reused.id).toBe("tag_2");
    });

    it("throws on an ambiguous active match rather than guessing", async () => {
        await expect(
            ensureTag({
                name: "Dup",
                list: async () => [
                    { id: "a", name: "Dup" },
                    { id: "b", name: "dup" },
                ],
                create: async (name) => ({ id: "c", name }),
            }),
        ).rejects.toThrow(/More than one tag/);
    });
});

describe("ensureProject / ensureClient", () => {
    it("ensureProject reuses by name", async () => {
        const result = await ensureProject({
            name: "Acme",
            list: async () => [{ id: "p_1", name: "Acme" }],
            create: async (name) => ({ id: "p_new", name }),
        });
        expect(result).toEqual({ entity: { id: "p_1", name: "Acme" }, id: "p_1", created: false });
    });

    it("ensureClient preserves the former alias's create-when-missing behavior", async () => {
        const result = await ensureClient({
            name: "New Co",
            list: async () => [],
            create: async (name) => ({ id: "c_new", name }),
        });
        expect(result.created).toBe(true);
        expect(result.entity.name).toBe("New Co");
    });

    it.each([
        ["project", ensureProject],
        ["client", ensureClient],
    ] as const)(
        "uses the %s noun when an ambiguous name needs intervention",
        async (noun, ensure) => {
            await expect(
                ensure({
                    name: "Duplicate",
                    list: async () => [
                        { id: "first", name: "Duplicate" },
                        { id: "second", name: "duplicate" },
                    ],
                    create: async (name) => ({ id: "new", name }),
                }),
            ).rejects.toThrow(new RegExp(`More than one ${noun} is named`));
        },
    );
});

function fakeAdapter(
    current: string | undefined | Record<string, unknown>,
    { failArchive = false, failDelete }: { failArchive?: boolean; failDelete?: Error } = {},
) {
    const order: string[] = [];
    const archiveInputs: unknown[] = [];
    const currentRecord =
        current !== null && typeof current === "object" ? current : { name: current };
    return {
        order,
        archiveInputs,
        adapter: {
            getCurrent: async (_target: { workspaceId: string; id: string }) => {
                order.push("getCurrent");
                return { ...currentRecord };
            },
            archive: async (input: unknown) => {
                order.push("archive");
                archiveInputs.push(input);
                if (failArchive) throw new Error("archive failed");
            },
            delete: async (_target: { workspaceId: string; id: string }) => {
                order.push("delete");
                if (failDelete) throw failDelete;
            },
        },
    };
}

describe("archiveThenDeleteProject", () => {
    it("GETs the name, archives (flattened archived:true), then deletes — in that order", async () => {
        const f = fakeAdapter("Acme");
        const result = await archiveThenDeleteProject({
            workspaceId: "ws",
            id: "p_1",
            adapter: f.adapter,
        });
        expect(f.order).toEqual(["getCurrent", "archive", "delete"]);
        expect(f.archiveInputs).toEqual([
            { workspaceId: "ws", id: "p_1", current: { name: "Acme" } },
        ]);
        expect(result).toEqual({
            id: "p_1",
            projectId: "p_1",
            clientId: "p_1",
            archived: true,
            deleted: true,
        });
    });

    it("skips the GET + archive steps when alreadyArchived is set", async () => {
        const f = fakeAdapter("Acme");
        const result = await archiveThenDeleteProject({
            workspaceId: "ws",
            id: "p_2",
            adapter: f.adapter,
            alreadyArchived: true,
        });
        expect(f.order).toEqual(["delete"]);
        expect(f.archiveInputs).toEqual([]);
        expect(result.archived).toBe(false);
        expect(result.deleted).toBe(true);
    });

    it("throws BEFORE archiving when the entity has no name to carry through the replace-PUT", async () => {
        const f = fakeAdapter(undefined);
        await expect(
            archiveThenDeleteProject({ workspaceId: "ws", id: "p_3", adapter: f.adapter }),
        ).rejects.toThrow(/Cannot archive project before delete.*no name/);
        expect(f.order).toEqual(["getCurrent"]);
        expect(f.archiveInputs).toEqual([]);
    });

    it("rejects a truthy non-string current name before the replacement archive", async () => {
        const f = fakeAdapter({ name: 123 });
        await expect(
            archiveThenDeleteProject({ workspaceId: "ws", id: "p_non_string", adapter: f.adapter }),
        ).rejects.toThrow(/Cannot archive project before delete.*no name/);
        expect(f.order).toEqual(["getCurrent"]);
        expect(f.archiveInputs).toEqual([]);
    });

    it("does not delete when the replacement archive fails", async () => {
        const f = fakeAdapter("Acme", { failArchive: true });
        await expect(
            archiveThenDeleteProject({ workspaceId: "ws", id: "p_4", adapter: f.adapter }),
        ).rejects.toThrow("archive failed");
        expect(f.order).toEqual(["getCurrent", "archive"]);
    });
});

describe("archiveThenDelete when the delete fails after the archive", () => {
    it.each([
        ["project", archiveThenDeleteProject],
        ["client", archiveThenDeleteClient],
    ] as const)("says the %s was archived, and keeps the original error catchable", async (entity, run) => {
        const original = new BadRequestError({ statusCode: 400, body: { message: "Cannot delete an active project", code: 501 } });
        const f = fakeAdapter("Acme", { failDelete: original });

        const failure: unknown = await run({ workspaceId: "ws", id: "x_1", adapter: f.adapter }).then(
            () => undefined,
            (error: unknown) => error,
        );

        expect(f.order).toEqual(["getCurrent", "archive", "delete"]);
        expect((failure as Error).message).toMatch(new RegExp(`${entity} x_1 was archived, but the delete failed: BadRequestError`));
        expect((failure as PartialOperationError).operation).toEqual({
            entity,
            id: "x_1",
            applied: ["archive"],
            failed: "delete",
            // AM-4: a 400 reply does not prove that the delete was not applied.
            failedOutcome: "unknown",
        });
        expect((failure as Error).cause).toBe(original);
        expect((failure as BadRequestError).statusCode).toBe(400);
        expect(failure).toBeInstanceOf(BadRequestError);
        expect(failure).toBeInstanceOf(PartialOperationError);
    });

    it("marks the delete outcome unknown when Clockify's answer was lost", async () => {
        const f = fakeAdapter("Acme", { failDelete: new InternalServerError({ message: "boom", statusCode: 503 }) });

        const failure = await archiveThenDeleteProject({ workspaceId: "ws", id: "p_9", adapter: f.adapter }).catch(
            (error: unknown) => error,
        );

        expect((failure as PartialOperationError).operation).toMatchObject({ applied: ["archive"], failedOutcome: "unknown" });
        expect(classifyWriteOutcome(failure)).toBe("possibly-committed");
    });

    it("leaves the response body out of the message, as the SDK's own errors do", async () => {
        const original = new BadRequestError({ message: "Name echoed-secret-value is in use", code: 501 });
        const f = fakeAdapter("Acme", { failDelete: original });

        const failure = (await archiveThenDeleteProject({ workspaceId: "ws", id: "p_7", adapter: f.adapter }).catch((error: unknown) => error)) as Error;

        expect(failure.message).toContain("was archived, but the delete failed");
        expect(failure.message).not.toContain("echoed-secret-value");
        expect((failure as BadRequestError).body).toEqual(original.body);
    });

    it("keeps an aborted delete readable and classifiable", async () => {
        const aborted = new DOMException("The operation was aborted.", "AbortError");
        const f = fakeAdapter("Acme", { failDelete: aborted as unknown as Error });

        const failure = (await archiveThenDeleteProject({ workspaceId: "ws", id: "p_6", adapter: f.adapter }).catch((error: unknown) => error)) as Error;

        expect(() => failure.name).not.toThrow();
        expect(failure.name).toBe("AbortError");
        expect(failure).toBeInstanceOf(PartialOperationError);
        expect(failure.cause).toBe(aborted);
        expect(classifyWriteOutcome(failure)).toBe("possibly-committed");
        expect((failure as PartialOperationError).operation).toMatchObject({ applied: ["archive"], failedOutcome: "unknown" });
    });

    it("reports a delete that Clockify's rate limit refused as a half-done change, and sends nothing again", async () => {
        const once = { rateLimitRetries: 2, random: () => 0 };
        const run = (send: (work: () => Promise<unknown>) => Promise<unknown>) => {
            const f = fakeAdapter("Acme", { failDelete: new RateLimitError({ statusCode: 429, body: { message: "Too many requests!", code: 501 } }) });
            return send(() => archiveThenDeleteProject({ workspaceId: "ws", id: "p_5", adapter: f.adapter }))
                .then((value) => ({ value, order: f.order }), (error: unknown) => ({ error, order: f.order }));
        };
        const operation = { applied: ["archive"], failed: "delete", failedOutcome: "not-applied" };
        const order = ["getCurrent", "archive", "delete"];

        expect(await run((work) => runWrite(work, once))).toMatchObject({
            value: { status: "possibly-committed", cause: "rate-limited", error: { operation } }, order,
        });
        expect(await run((work) => resendRefusedWrite(work, once))).toMatchObject({ error: { operation }, order });
    });

    it("passes the delete error through untouched when nothing was archived by the call", async () => {
        const original = new Error("gone");
        const f = fakeAdapter("Acme", { failDelete: original });

        await expect(
            archiveThenDeleteProject({ workspaceId: "ws", id: "p_8", adapter: f.adapter, alreadyArchived: true }),
        ).rejects.toBe(original);
    });
});

describe("archiveThenDeleteClient", () => {
    it("GETs the name, archives via the BODY-ENVELOPE quirk, then deletes — in that order", async () => {
        const f = fakeAdapter("Globex");
        const result = await archiveThenDeleteClient({
            workspaceId: "ws",
            id: "c_1",
            adapter: f.adapter,
        });
        expect(f.order).toEqual(["getCurrent", "archive", "delete"]);
        expect(f.archiveInputs).toEqual([
            { workspaceId: "ws", id: "c_1", current: { name: "Globex" } },
        ]);
        expect(result).toEqual({
            id: "c_1",
            projectId: "c_1",
            clientId: "c_1",
            archived: true,
            deleted: true,
        });
    });

    it("preserves every current editable value while archiving, including false and empty strings", async () => {
        const f = fakeAdapter({
            name: "Globex",
            address: "",
            currencyCode: "USD",
            email: "",
            note: "",
            archived: false,
        });

        await archiveThenDeleteClient({
            workspaceId: "ws",
            id: "c_preserve",
            adapter: f.adapter,
        });

        expect(f.archiveInputs).toEqual([
            {
                workspaceId: "ws",
                id: "c_preserve",
                current: {
                    name: "Globex",
                    address: "",
                    currencyCode: "USD",
                    email: "",
                    note: "",
                    archived: false,
                },
            },
        ]);
    });

    it("bypasses get-current and replacement archive when already archived", async () => {
        const f = fakeAdapter("Globex");
        const result = await archiveThenDeleteClient({
            workspaceId: "ws",
            id: "c_archived",
            adapter: f.adapter,
            alreadyArchived: true,
        });

        expect(f.order).toEqual(["delete"]);
        expect(f.archiveInputs).toEqual([]);
        expect(result).toMatchObject({ archived: false, deleted: true });
    });

    it("throws (noun 'client') BEFORE archiving when the client has no name", async () => {
        const f = fakeAdapter("");
        await expect(
            archiveThenDeleteClient({ workspaceId: "ws", id: "c_2", adapter: f.adapter }),
        ).rejects.toThrow(/Cannot archive client before delete.*no name/);
        expect(f.order).toEqual(["getCurrent"]);
        expect(f.archiveInputs).toEqual([]);
    });
});

describe("ensure* created flag and server-side name conflicts (security-deep-audit)", () => {
    it("only the single-flight owner reports created: true; joiners report a reuse", async () => {
        let creates = 0;
        const options = {
            name: "Joined",
            scopeKey: "workspace-1:tag:joined",
            list: async () => [] as NamedRecord[],
            create: async (name: string) => {
                creates += 1;
                await Promise.resolve();
                return { id: "tag-joined", name };
            },
        };
        const results = await Promise.all([ensureTag(options), ensureTag(options), ensureTag(options)]);
        expect(creates).toBe(1);
        expect(results.map((r) => r.id)).toEqual(["tag-joined", "tag-joined", "tag-joined"]);
        expect(results.map((r) => r.created)).toEqual([true, false, false]);
    });

    it("reuses the winner when create loses a cross-process race with an already-exists 400", async () => {
        let lists = 0;
        const winner = { id: "p-other", name: "Sprint" };
        const result = await ensureProject({
            name: "Sprint",
            list: async () => (lists++ === 0 ? [] : [winner]),
            create: async () => {
                throw Object.assign(new Error("Project with this name already exists"), {
                    statusCode: 400,
                    body: { message: "Project with this name already exists", code: 501 },
                });
            },
        });
        expect(result).toEqual({ entity: winner, id: "p-other", created: false });
        expect(lists).toBe(2);
    });

    it("rethrows the original create error when the re-list still finds no usable match", async () => {
        const conflict = Object.assign(new Error("Tag with this name already exists"), { statusCode: 400 });
        await expect(
            ensureTag({
                name: "Held",
                list: async () => [{ id: "t-arch", name: "Held", archived: true }],
                create: async () => {
                    throw conflict;
                },
            }),
        ).rejects.toBe(conflict);
    });

    it("reuses the winner when create loses a cross-process race with a 409", async () => {
        let lists = 0;
        const winner = { id: "t-other", name: "Focus" };
        const result = await ensureTag({
            name: "Focus",
            list: async () => (lists++ === 0 ? [] : [winner]),
            create: async () => {
                throw Object.assign(new Error("Conflict"), { statusCode: 409 });
            },
        });
        expect(result).toEqual({ entity: winner, id: "t-other", created: false });
        expect(lists).toBe(2);
    });

    it.each([null, undefined])("rethrows a create that rejected with %s", async (reason) => {
        let lists = 0;
        await expect(
            ensureTag({
                name: "Focus",
                list: async () => {
                    lists += 1;
                    return [];
                },
                create: async () => {
                    throw reason as unknown as Error;
                },
            }),
        ).rejects.toBe(reason);
        expect(lists).toBe(1);
    });

    it("does not re-list after a create failure that is not a 400/409 conflict", async () => {
        let lists = 0;
        const outage = Object.assign(new Error("Service Unavailable"), { statusCode: 503 });
        await expect(
            ensureClient({
                name: "Acme",
                list: async () => {
                    lists += 1;
                    return [];
                },
                create: async () => {
                    throw outage;
                },
            }),
        ).rejects.toBe(outage);
        expect(lists).toBe(1);
    });
});

it("deletes an already archived GET result in two operations", async () => {
    const operations: string[] = [];
    const receipt = await archiveThenDeleteProject({
        workspaceId: crypto.randomUUID(), id: crypto.randomUUID(),
        adapter: {
            getCurrent: async () => { operations.push("GET"); return { name: "Example", archived: true }; },
            archive: async () => { operations.push("PUT"); },
            delete: async () => { operations.push("DELETE"); },
        },
    });
    expect(operations).toEqual(["GET", "DELETE"]);
    expect(receipt.archived).toBe(false);
});
