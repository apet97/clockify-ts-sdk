import { expectTypeOf, test } from "vitest";

import { type Action, type Capability, type CapabilityPlan, type Workspace } from "@apet97/clockify115-sdk";
import type { OperationName } from "@apet97/clockify115-sdk/operations";

test("the capability action is the exact catalog union", () => {
    expectTypeOf<Action>().toEqualTypeOf<OperationName>();
    expectTypeOf<Parameters<Workspace["can"]>[0]>().toEqualTypeOf<Action>();
    expectTypeOf<ReturnType<Workspace["can"]>>().toEqualTypeOf<Capability>();
    expectTypeOf<"projects.notAnOperation">().not.toExtend<Action>();
});

test("narrowing a decision exposes the evidence a caller can act on", () => {
    type Documented = Extract<Capability, { evidence: "documented" }>;
    expectTypeOf<Documented["requiredPlan"]>().toEqualTypeOf<CapabilityPlan>();
    expectTypeOf<Documented["recovery"]>().toEqualTypeOf<string>();
    expectTypeOf<Documented["status"]>().toEqualTypeOf<"restricted">();
    type Observation = Extract<Capability, { evidence: "observed" }>;
    expectTypeOf<Observation["match"]["recordedCase"]>().toEqualTypeOf<string>();
    expectTypeOf<Extract<Capability, { status: "unknown" }>["source"]>().toEqualTypeOf<undefined>();
});
