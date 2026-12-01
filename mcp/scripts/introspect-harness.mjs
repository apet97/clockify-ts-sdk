export function fakeContext() {
    const guard = new Proxy(function () {
        throw new Error("tool handler must not be called during introspection");
    }, {
        get: () => guard,
        apply: () => {
            throw new Error("tool handler must not be called during introspection");
        },
    });
    return { workspaceId: "ws-introspect", client: guard };
}
