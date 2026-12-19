import { expectTypeOf } from "expect-type";
import { test } from "vitest";

import {
    behavior, inContext, policy, weakestLabel,
    type BehaviorPolicy, type Claim, type ClaimContext, type EvidenceLabel, type OperationBehavior,
} from "@apet97/clockify115-sdk/behavior";

test("behavior takes the operation-name union", () => {
    expectTypeOf(behavior("tags.update")).toEqualTypeOf<OperationBehavior>();
    // @ts-expect-error an unknown operation is a compile error
    behavior("tags.nope");
    expectTypeOf(behavior("tags.update").repeatSafe).toEqualTypeOf<readonly Claim[]>();
});

test("labels, contexts and policies are typed and read-only", () => {
    expectTypeOf(weakestLabel("observed", "unknown")).toEqualTypeOf<EvidenceLabel>();
    // @ts-expect-error not a label
    weakestLabel("certain");
    expectTypeOf(inContext<number>({ id: "a", label: "observed" }, { plan: "ENTERPRISE" })).toEqualTypeOf<Claim<number> | undefined>();
    expectTypeOf<ClaimContext["plan"]>().toEqualTypeOf<string | undefined>();
    expectTypeOf(policy).toEqualTypeOf<BehaviorPolicy>();
    expectTypeOf(policy.lag.notFoundPause).toEqualTypeOf<number>();
    // @ts-expect-error policies are read-only
    policy.lag.notFoundPause = 1;
});
