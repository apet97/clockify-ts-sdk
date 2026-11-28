import { describe, expect, it, vi } from "vitest";

import { resolveLiveMutationPrefix, runLiveTagRoundTrip } from "./live-sandbox-support.js";

describe("wrapper live sandbox support", () => {
    const PREFIX = "clockify115-live-20260712T050607890Z-a1b2c3d4-";
    const armed = {
        runLive: "1",
        apiKey: "key",
        workspaceId: "workspace",
        workspaceConfirm: "workspace",
        prefix: PREFIX,
    };

    it("stays offline unless CLOCKIFY_RUN_LIVE_E2E explicitly requests live E2E", () => {
        // Regression: ambient shell credentials alone used to arm the suite and
        // crash an ordinary `npm test` with "Live mutation prefix is missing or
        // invalid." before a single test was collected.
        expect(resolveLiveMutationPrefix({})).toBeUndefined();
        expect(
            resolveLiveMutationPrefix({ apiKey: "key", workspaceId: "workspace" }),
        ).toBeUndefined();
        expect(resolveLiveMutationPrefix({ apiKey: "key" })).toBeUndefined();
        expect(resolveLiveMutationPrefix({ workspaceId: "workspace" })).toBeUndefined();
        // Even a fully armed environment is inert without the opt-in.
        const { runLive: _runLive, ...withoutOptIn } = armed;
        expect(resolveLiveMutationPrefix(withoutOptIn)).toBeUndefined();
        expect(resolveLiveMutationPrefix({ ...armed, runLive: "" })).toBeUndefined();
        expect(resolveLiveMutationPrefix({ ...armed, runLive: "  " })).toBeUndefined();
    });

    it("rejects an opt-in value other than the literal 1 instead of silently skipping", () => {
        for (const runLive of ["0", "true", "yes", "11", "1 1"]) {
            expect(() => resolveLiveMutationPrefix({ ...armed, runLive })).toThrow("opt-in");
        }
    });

    it("fails closed on a requested run with missing or partial credentials", () => {
        // A requested live run with no credentials must not report a green,
        // fully skipped suite.
        expect(() => resolveLiveMutationPrefix({ runLive: "1" })).toThrow("incomplete");
        expect(() =>
            resolveLiveMutationPrefix({ ...armed, apiKey: "" }),
        ).toThrow("incomplete");
        expect(() =>
            resolveLiveMutationPrefix({ ...armed, workspaceId: "   " }),
        ).toThrow("incomplete");
    });

    it("requires an orchestrator prefix and matching workspace confirmation", () => {
        expect(resolveLiveMutationPrefix(armed)).toBe(PREFIX);
        expect(resolveLiveMutationPrefix({ ...armed, runLive: " 1 " })).toBe(PREFIX);
        expect(() =>
            resolveLiveMutationPrefix({ ...armed, workspaceConfirm: "different" }),
        ).toThrow("unconfirmed");
        const { workspaceConfirm: _confirm, ...unconfirmed } = armed;
        expect(() => resolveLiveMutationPrefix(unconfirmed)).toThrow("unconfirmed");
        expect(() => resolveLiveMutationPrefix({ ...armed, prefix: "" })).toThrow("prefix");
        const { prefix: _prefix, ...unprefixed } = armed;
        expect(() => resolveLiveMutationPrefix(unprefixed)).toThrow("prefix");
        expect(() =>
            resolveLiveMutationPrefix({ ...armed, prefix: "clockify115-live-unsafe path-" }),
        ).toThrow("prefix");
    });

    it("creates, gets, updates, and always deletes the prefixed tag", async () => {
        const calls: string[] = [];
        const result = await runLiveTagRoundTrip({
            workspaceId: "workspace",
            prefix: "clockify115-live-20260712T050607890Z-a1b2c3d4-",
            operations: {
                create: vi.fn(async (name) => {
                    calls.push(`create:${name}`);
                    return { id: "tag-id", name };
                }),
                get: vi.fn(async (tagId) => {
                    calls.push(`get:${tagId}`);
                    return {
                        id: tagId,
                        name: "clockify115-live-20260712T050607890Z-a1b2c3d4-sdk-tag",
                    };
                }),
                update: vi.fn(async (tagId, name) => {
                    calls.push(`update:${tagId}:${name}`);
                    return { id: tagId, name };
                }),
                delete: vi.fn(async (tagId) => {
                    calls.push(`delete:${tagId}`);
                }),
            },
        });

        expect(result.tagId).toBe("tag-id");
        expect(result.createdName).toBe(
            "clockify115-live-20260712T050607890Z-a1b2c3d4-sdk-tag",
        );
        expect(result.updatedName).toBe(
            "clockify115-live-20260712T050607890Z-a1b2c3d4-sdk-tag-updated",
        );
        expect(calls).toEqual([
            "create:clockify115-live-20260712T050607890Z-a1b2c3d4-sdk-tag",
            "get:tag-id",
            "update:tag-id:clockify115-live-20260712T050607890Z-a1b2c3d4-sdk-tag-updated",
            "delete:tag-id",
        ]);
    });

    it("deletes the tag when the update assertion path fails", async () => {
        const deleted: string[] = [];

        await expect(
            runLiveTagRoundTrip({
                workspaceId: "workspace",
                prefix: "clockify115-live-20260712T050607890Z-a1b2c3d4-",
                operations: {
                    create: async (name) => ({ id: "tag-id", name }),
                    get: async (tagId) => ({
                        id: tagId,
                        name: "clockify115-live-20260712T050607890Z-a1b2c3d4-sdk-tag",
                    }),
                    update: async () => {
                        throw new Error("update failed");
                    },
                    delete: async (tagId) => {
                        deleted.push(tagId);
                    },
                },
            }),
        ).rejects.toThrow("update failed");
        expect(deleted).toEqual(["tag-id"]);
    });
});
