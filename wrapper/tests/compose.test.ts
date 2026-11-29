import { describe, expect, it } from "vitest";

import { leftBehindNote, runComposition, type CompositionStep } from "../compose.js";
import { ClockifyApiError, ClockifyApiTimeoutError } from "../index.js";

describe("runComposition", () => {
    it("runs all steps and reports ok, accumulating created + reused", async () => {
        const steps: CompositionStep[] = [
            { label: "client", required: false, run: async () => ({ kind: "done", reused: [{ type: "client", id: "c1", name: "Acme" }] }) },
            { label: "project", required: true, run: async () => ({ kind: "done", created: [{ type: "project", id: "p1", name: "Launch" }], undo: async () => {} }) },
        ];
        const outcome = await runComposition(steps);
        expect(outcome.status.kind).toBe("ok");
        expect(outcome.created).toEqual([{ type: "project", id: "p1", name: "Launch" }]);
        expect(outcome.reused).toEqual([{ type: "client", id: "c1", name: "Acme" }]);
    });

    it("rolls back created entities in REVERSE order when a required step fails", async () => {
        const undone: string[] = [];
        // A create rejected with a 4xx: definitely-failed, so the note may be clean.
        const boom = new ClockifyApiError({ message: "tasks.create 400", statusCode: 400 });
        const steps: CompositionStep[] = [
            {
                label: "client",
                required: false,
                run: async () => ({ kind: "done", created: [{ type: "client", id: "c1", name: "Acme" }], undo: async () => { undone.push("client"); } }),
            },
            {
                label: "project",
                required: false,
                run: async () => ({ kind: "done", created: [{ type: "project", id: "p1", name: "Launch" }], undo: async () => { undone.push("project"); } }),
            },
            { label: "task", required: true, run: async () => { throw boom; } },
        ];
        const outcome = await runComposition(steps);
        expect(outcome.status.kind).toBe("failed");
        if (outcome.status.kind === "failed") {
            expect(outcome.status.label).toBe("task");
            expect(outcome.status.message).toContain("tasks.create 400");
            // The raw thrown value survives by identity so a caller can rethrow it
            // with its original class/status instead of a bare Error.
            expect(outcome.status.error).toBe(boom);
            expect(outcome.status.rolledBack.map((r) => r.type)).toEqual(["project", "client"]);
            expect(outcome.status.rollbackWarnings).toEqual([]);
        }
        // reverse order: project undone before client
        expect(undone).toEqual(["project", "client"]);
    });

    it("warns that a create with no undo could not be rolled back", async () => {
        const steps: CompositionStep[] = [
            // created but NO undo: nothing can compensate it, and the receipt must say so
            // rather than reporting a clean workspace via leftBehindNote.
            { label: "project", required: false, run: async () => ({ kind: "done", created: [{ type: "project", id: "p1", name: "Launch" }] }) },
            { label: "task", required: true, run: async () => { throw new ClockifyApiError({ message: "tasks.create 400", statusCode: 400 }); } },
        ];
        const outcome = await runComposition(steps);
        expect(outcome.status.kind).toBe("failed");
        if (outcome.status.kind === "failed") {
            expect(outcome.status.rolledBack).toEqual([]);
            expect(outcome.status.rollbackWarnings).toHaveLength(1);
            expect(outcome.status.rollbackWarnings[0]?.code).toBe("no_undo");
            expect(outcome.status.rollbackWarnings[0]?.message).toContain("project Launch");
            expect(leftBehindNote(outcome.status.rollbackWarnings).startsWith("WARNING:")).toBe(true);
        }
    });

    it("never rolls back a REUSED entity (no undo on the reuse branch)", async () => {
        const undone: string[] = [];
        const steps: CompositionStep[] = [
            // reused client: NO undo even though a later required step fails
            { label: "client", required: false, run: async () => ({ kind: "done", reused: [{ type: "client", id: "c9", name: "Acme" }] }) },
            {
                label: "project",
                required: false,
                run: async () => ({ kind: "done", created: [{ type: "project", id: "p1", name: "Launch" }], undo: async () => { undone.push("project"); } }),
            },
            { label: "task", required: true, run: async () => { throw new Error("boom"); } },
        ];
        const outcome = await runComposition(steps);
        expect(outcome.status.kind).toBe("failed");
        // only the created project was rolled back; the reused client was not touched
        expect(undone).toEqual(["project"]);
        if (outcome.status.kind === "failed") {
            expect(outcome.status.rolledBack.map((r) => r.id)).toEqual(["p1"]);
        }
    });

    it("a best-effort step failure warns and the run continues", async () => {
        const steps: CompositionStep[] = [
            { label: "project", required: true, run: async () => ({ kind: "done", created: [{ type: "project", id: "p1" }], undo: async () => {} }) },
            { label: "timer", required: false, run: async () => { throw new Error("start failed"); } },
        ];
        const outcome = await runComposition(steps);
        expect(outcome.status.kind).toBe("ok");
        expect(outcome.warnings).toContainEqual({ code: "step_failed", message: "timer: start failed" });
    });

    it("surfaces rollbackWarnings when an undo itself throws", async () => {
        const steps: CompositionStep[] = [
            {
                label: "project",
                required: false,
                run: async () => ({ kind: "done", created: [{ type: "project", id: "p1", name: "Launch" }], undo: async () => { throw new Error("delete 400"); } }),
            },
            { label: "task", required: true, run: async () => { throw new ClockifyApiError({ message: "nope", statusCode: 400 }); } },
        ];
        const outcome = await runComposition(steps);
        expect(outcome.status.kind).toBe("failed");
        if (outcome.status.kind === "failed") {
            expect(outcome.status.rollbackWarnings).toHaveLength(1);
            expect(outcome.status.rollbackWarnings[0]!.code).toBe("rollback_failed");
            expect(outcome.status.rollbackWarnings[0]!.message).toContain("project Launch");
        }
    });
});

describe("leftBehindNote", () => {
    it("is reassuring only when rollback was clean", () => {
        expect(leftBehindNote([])).toBe("Nothing partial was left behind.");
    });

    it("warns truthfully when rollback left items behind", () => {
        const note = leftBehindNote([{ message: "Could not roll back project Launch: delete 400" }]);
        expect(note).toContain("could NOT be rolled back");
        expect(note).toContain("project Launch");
    });
});

describe("runComposition with non-stringifiable thrown values (security-deep-audit)", () => {
    it("still rolls back completed creates when a required step throws a null-prototype object", async () => {
        const undone: string[] = [];
        const outcome = await runComposition([
            {
                label: "client",
                required: true,
                run: async () => ({
                    kind: "done",
                    created: [{ type: "client", id: "c1", name: "Acme" }],
                    undo: async () => {
                        undone.push("c1");
                    },
                }),
            },
            {
                label: "project",
                required: true,
                run: async () => {
                    throw Object.create(null);
                },
            },
        ]);
        expect(undone).toEqual(["c1"]);
        expect(outcome.status).toMatchObject({ kind: "failed", label: "project", rolledBack: [{ id: "c1" }] });
    });

    it("keeps undoing earlier steps when one undo throws a non-stringifiable value", async () => {
        const undone: string[] = [];
        const outcome = await runComposition([
            {
                label: "a",
                required: true,
                run: async () => ({
                    kind: "done",
                    created: [{ type: "client", id: "c1" }],
                    undo: async () => {
                        undone.push("c1");
                    },
                }),
            },
            {
                label: "b",
                required: true,
                run: async () => ({
                    kind: "done",
                    created: [{ type: "project", id: "p1" }],
                    undo: async () => {
                        // eslint-disable-next-line @typescript-eslint/only-throw-error -- the hostile non-Error value is the point
                        throw {
                            toString() {
                                throw new Error("boom");
                            },
                        };
                    },
                }),
            },
            {
                label: "c",
                required: true,
                classifyFailure: () => "definitely-failed",
                run: async () => {
                    throw new Error("step c failed");
                },
            },
        ]);
        expect(undone).toEqual(["c1"]);
        expect(outcome.status).toMatchObject({ kind: "failed", message: "step c failed", rolledBack: [{ id: "c1" }] });
        if (outcome.status.kind === "failed") {
            expect(outcome.status.rollbackWarnings).toHaveLength(1);
            expect(outcome.status.rollbackWarnings[0]!.code).toBe("rollback_failed");
        }
    });
});

// F3 (formal/sdk WorkPackageComposition `CleanNoteIsTruthful`): a step whose
// write may have been applied before it failed (timeout, connection error, 5xx)
// never leaves "Nothing partial was left behind." -- it registered no undo, so
// nothing was rolled back, and the entity may exist on Clockify.
describe("runComposition never calls a possibly-committed failure clean (F3)", () => {
    const rejected400 = () => new ClockifyApiError({ statusCode: 400, body: { message: "bad name" } });

    it("warns when a required step's own create timed out after it may have applied", async () => {
        const outcome = await runComposition([
            { label: "project", required: true, run: async () => { throw new ClockifyApiTimeoutError("Request timed out"); } },
        ]);
        expect(outcome.status.kind).toBe("failed");
        if (outcome.status.kind === "failed") {
            expect(outcome.status.rollbackWarnings).toEqual([
                expect.objectContaining({ code: "possibly_committed", message: expect.stringContaining("project") }),
            ]);
            const note = leftBehindNote(outcome.status.rollbackWarnings);
            expect(note).not.toBe("Nothing partial was left behind.");
            expect(note).toContain("project");
        }
    });

    it("remembers a best-effort create that failed ambiguously when a later required step fails 4xx", async () => {
        // The skill's F3 trace: client create times out (Clockify created it),
        // becomes a step_failed warning; the project then gets a 400.
        const outcome = await runComposition([
            { label: "client", required: false, run: async () => { throw new ClockifyApiError({ statusCode: 502, body: "Bad Gateway" }); } },
            { label: "project", required: true, run: async () => { throw rejected400(); } },
        ]);
        expect(outcome.status.kind).toBe("failed");
        if (outcome.status.kind === "failed") {
            expect(outcome.status.rollbackWarnings).toHaveLength(1);
            expect(outcome.status.rollbackWarnings[0]).toMatchObject({ code: "possibly_committed" });
            expect(outcome.status.rollbackWarnings[0]!.message).toContain("client");
            expect(leftBehindNote(outcome.status.rollbackWarnings)).not.toBe("Nothing partial was left behind.");
        }
    });

    it("treats a status-less transport failure and a non-SDK error as possibly-committed by default", async () => {
        for (const thrown of [new ClockifyApiError({ message: "fetch failed", cause: new TypeError("socket hang up") }), new Error("idOf: malformed create response")]) {
            const outcome = await runComposition([
                { label: "task", required: true, run: async () => { throw thrown; } },
            ]);
            expect(outcome.status.kind === "failed" && outcome.status.rollbackWarnings.map((w) => w.code)).toEqual(["possibly_committed"]);
        }
    });

    it("keeps the clean note for a definite 4xx rejection", async () => {
        const outcome = await runComposition([
            { label: "client", required: false, run: async () => { throw rejected400(); } },
            { label: "project", required: true, run: async () => { throw rejected400(); } },
        ]);
        expect(outcome.status.kind === "failed" && leftBehindNote(outcome.status.rollbackWarnings)).toBe("Nothing partial was left behind.");
    });

    it("surfaces a best-effort ambiguous failure as possibly_committed on the ok path", async () => {
        // A best-effort client create answers 502 (Clockify may have created it),
        // then the required project create succeeds: the run is ok, but the
        // receipt must not let a caller treat the client as cleanly absent.
        const outcome = await runComposition([
            { label: "client", required: false, run: async () => { throw new ClockifyApiError({ statusCode: 502, body: "Bad Gateway" }); } },
            { label: "project", required: true, run: async () => ({ kind: "done", created: [{ type: "project", id: "p1" }], undo: async () => {} }) },
        ]);
        expect(outcome.status.kind).toBe("ok");
        const committed = outcome.warnings.filter((w) => w.code === "possibly_committed");
        expect(committed).toHaveLength(1);
        expect(committed[0]!.message).toContain("client");
        expect(committed[0]!.message).toContain("verify");
    });

    it("keeps a definite best-effort failure as a plain step_failed on the ok path", async () => {
        const outcome = await runComposition([
            { label: "client", required: false, run: async () => { throw rejected400(); } },
            { label: "project", required: true, run: async () => ({ kind: "done" }) },
        ]);
        expect(outcome.status.kind).toBe("ok");
        expect(outcome.warnings.map((w) => w.code)).toEqual(["step_failed"]);
    });

    it("lets a step declare a failure definite (e.g. a lookup that never reached its write)", async () => {
        const outcome = await runComposition([
            {
                label: "project",
                required: true,
                classifyFailure: () => "definitely-failed",
                run: async () => { throw new Error("project name is ambiguous"); },
            },
        ]);
        expect(outcome.status.kind === "failed" && outcome.status.rollbackWarnings).toEqual([]);
    });
});

// L2: a caller-supplied classifyFailure that throws must never escape
// runComposition -- an escape would skip the rollback of every completed step.
describe("runComposition with a throwing classifyFailure (L2)", () => {
    it("still rolls back completed creates and reports the failure as possibly committed", async () => {
        const undone: string[] = [];
        const outcome = await runComposition([
            {
                label: "client",
                required: true,
                run: async () => ({ kind: "done", created: [{ type: "client", id: "c1" }], undo: async () => { undone.push("c1"); } }),
            },
            {
                label: "project",
                required: true,
                classifyFailure: () => {
                    throw new Error("classifier bug");
                },
                run: async () => {
                    throw new Error("project create failed");
                },
            },
        ]);
        expect(undone).toEqual(["c1"]);
        expect(outcome.status).toMatchObject({ kind: "failed", label: "project", message: "project create failed", rolledBack: [{ id: "c1" }] });
        if (outcome.status.kind === "failed") {
            expect(outcome.status.rollbackWarnings.map((w) => w.code)).toEqual(["possibly_committed"]);
        }
    });

    it("treats a best-effort step's throwing classifier as possibly committed and continues", async () => {
        const outcome = await runComposition([
            {
                label: "tag",
                required: false,
                classifyFailure: () => {
                    throw new Error("classifier bug");
                },
                run: async () => {
                    throw new Error("tag create failed");
                },
            },
            { label: "project", required: true, run: async () => ({ kind: "done" }) },
        ]);
        expect(outcome.status.kind).toBe("ok");
        expect(outcome.warnings.map((w) => w.code)).toContain("possibly_committed");
    });
});
