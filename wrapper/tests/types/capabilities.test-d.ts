import { expectTypeOf, test } from "vitest";

import { type Action, type Capability, type Workspace } from "@apet97/clockify115-sdk";
import type { OperationName } from "@apet97/clockify115-sdk/operations";

test("the capability action is the exact catalog union", () => {
    expectTypeOf<Action>().toEqualTypeOf<OperationName>();
    expectTypeOf<Parameters<Workspace["can"]>[0]>().toEqualTypeOf<Action>();
    expectTypeOf<ReturnType<Workspace["can"]>>().toEqualTypeOf<Capability>();
    expectTypeOf<"projects.notAnOperation">().not.toExtend<Action>();
});
