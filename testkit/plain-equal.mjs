/**
 * Whether two JSON values have the same keys and values. The function of node:util with this name also compares prototypes. In a VM context (Jest,
 * and Vitest with --pool=vmThreads) structuredClone makes its copies with the prototypes of the outer context, so there no copy equals its original.
 */
export function isDeepStrictEqual(left, right) {
    if (Object.is(left, right)) return true;
    if (left === null || right === null || typeof left !== "object" || typeof right !== "object" || Array.isArray(left) !== Array.isArray(right)) return false;
    const keys = Object.keys(left);
    return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) && isDeepStrictEqual(left[key], right[key]));
}
