import { expect, type vi } from "vitest";

export async function untilCalled(mock: ReturnType<typeof vi.fn>): Promise<void> {
    for (let turn = 0; mock.mock.calls.length === 0 && turn < 1_000; turn++) await Promise.resolve();
    expect(mock).toHaveBeenCalled();
}
