export async function assertRejects(operation, message) {
    try {
        await operation();
    } catch {
        return;
    }
    throw new Error(message);
}
