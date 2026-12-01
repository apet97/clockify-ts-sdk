interface HostProcess {
    env?: Record<string, string | undefined>;
    versions?: { node?: string };
}

function hostProcess(): HostProcess | undefined {
    return typeof process !== "undefined" ? process : undefined;
}

export function hostEnv(): Record<string, string | undefined> {
    return hostProcess()?.env ?? {};
}

export function hostEnvVar(name: string): string | undefined {
    return hostEnv()[name];
}

export function hostNodeVersion(): string | undefined {
    return hostProcess()?.versions?.node;
}
