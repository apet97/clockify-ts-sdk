import { AsyncLocalStorage } from "node:async_hooks";

import { riskForTool, TOOL_RISK_BY_NAME } from "./tool-risk.js";

export const readOnlyCall = new AsyncLocalStorage<boolean>();

const isOffered = (tool: string): boolean => readOnlyCall.getStore() !== true || riskForTool(tool) === "read";

export const offeredTools = (tools: readonly string[]): string[] => tools.filter(isOffered);

export const offeredActions = <Action extends { tool: string }>(actions: readonly Action[]): Action[] =>
    actions.filter(({ tool }) => isOffered(tool));

const WRITE_TOOLS = Object.entries(TOOL_RISK_BY_NAME).flatMap(([name, risk]) => (risk === "read" ? [] : [name]));
const WRITE_TOOL = new RegExp(`\\b(?:${WRITE_TOOLS.join("|")})\\b`);

export const namesWriteTool = (text: string): boolean => WRITE_TOOL.test(text);

export const isOfferedText = (text: string): boolean => readOnlyCall.getStore() !== true || !namesWriteTool(text);

/** The sentences of a text that name no tool which a read-only server lacks. */
export const offeredSentences = (text: string): string => text.split(/(?<=\.) /).filter(isOfferedText).join(" ");
