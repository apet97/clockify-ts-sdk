// Value checks and a row lookup shared by the emulator modules.
export const text = value => typeof value === "string" && value.trim() !== "";
export const instant = value => typeof value === "string" && Number.isFinite(Date.parse(value));
export const plain = value => value !== null && typeof value === "object" && !Array.isArray(value);
export const find = (rows, id) => rows?.find(row => row.id === id);
