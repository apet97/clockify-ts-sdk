import { readPage } from "../iter.js";

/** An incomplete GET is not a safe source for a replacement or its permission checks. */
export async function completeDetail<T>(request: PromiseLike<T>): Promise<T> {
    const { data, partial, lastPageHeader } = await readPage(request);
    if (partial || lastPageHeader === false) throw new Error("Clockify returned an incomplete record. No change can be prepared from it.");
    return data;
}
