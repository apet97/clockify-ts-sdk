import type { Command } from "commander";

export type CliCommandRisk = "read" | "local" | "write" | "destructive";

interface ClassifiedLeafCommand {
    command: Command;
    path: readonly string[];
    risk: CliCommandRisk;
}

const commandRisks = new WeakMap<Command, CliCommandRisk>();
const declaredMutations = new WeakMap<Command, boolean>();
const writeMethods = new Set<string | undefined>(["POST", "PUT", "PATCH", "DELETE"]);

export function declareMutation(command: Command, mutates: boolean): void {
    declaredMutations.set(command, mutates);
}

export function isMutationCommand(command: Command): boolean {
    const declared = declaredMutations.get(command);
    if (declared !== undefined) return declared;
    if (command.name() === "api") {
        return writeMethods.has(command.args[0]?.toUpperCase());
    }
    const risk = commandRisks.get(command);
    return risk === "write" || risk === "destructive";
}

export function leafCommand(
    parent: Command,
    syntax: string,
    risk: CliCommandRisk,
): Command {
    if (commandRisks.has(parent)) {
        throw new Error(`A classified leaf cannot become a grouping node: ${parent.name()}`);
    }

    const name = commandName(syntax);
    if (parent.commands.some((command) => command.name() === name)) {
        throw new Error(`Command ${name} is already classified or registered under ${parent.name()}`);
    }

    const command = parent.command(syntax);
    if (commandRisks.has(command)) {
        throw new Error(`Command ${name} is already classified`);
    }
    commandRisks.set(command, risk);
    return command;
}

export function collectClassifiedLeaves(root: Command): readonly ClassifiedLeafCommand[] {
    const leaves: ClassifiedLeafCommand[] = [];

    const visit = (command: Command, path: readonly string[]): void => {
        const risk = commandRisks.get(command);
        if (command.commands.length > 0) {
            if (risk !== undefined) {
                throw new Error(`Classified command ${path.join(" ")} is a grouping node`);
            }
            for (const child of command.commands) {
                visit(child, [...path, child.name()]);
            }
            return;
        }

        if (risk === undefined) {
            throw new Error(`Unclassified CLI leaf: ${path.join(" ")}`);
        }
        leaves.push({ command, path, risk });
    };

    for (const command of root.commands) {
        visit(command, [command.name()]);
    }
    return leaves;
}

function commandName(syntax: string): string {
    const [name] = syntax.trim().split(/[\s<[\]]/u);
    if (!name) throw new Error("Leaf command syntax must include a command name");
    return name;
}
