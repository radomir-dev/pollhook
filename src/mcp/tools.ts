import { rpc } from "../cli/rpc.ts";
import type { Config } from "../config.ts";

export interface ToolCall {
  name: string;
  arguments: Record<string, unknown>;
}

export interface ToolResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

export const TOOLS = [
  {
    name: "status",
    description:
      "The daemon's view of every target: last and next poll, degraded adapters, quota, sink health.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "deliveries",
    description: "Recent deliveries from the store, newest first.",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string", description: "owner/name, the default is every target" },
        event: { type: "string", description: "event name, see `pollhook events`" },
        limit: { type: "number", description: "how many to return, default 20" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "wait",
    description:
      "Blocks until a matching delivery arrives and returns it. Times out with isError, like `pollhook wait`.",
    inputSchema: {
      type: "object",
      properties: {
        event: { type: "string", description: "event name, required" },
        repo: { type: "string" },
        timeout: { type: "number", description: "seconds to wait, default 1800" },
      },
      required: ["event"],
      additionalProperties: false,
    },
  },
] as const;

export async function callTool(config: Config, call: ToolCall): Promise<ToolResult> {
  switch (call.name) {
    case "status":
      return text(unwrap(await rpc(config, { op: "status" })));
    case "deliveries":
      return deliveriesTool(config, call.arguments);
    case "wait":
      return waitTool(config, call.arguments);
    default:
      return { content: [{ type: "text", text: `unknown tool ${call.name}` }], isError: true };
  }
}

async function deliveriesTool(config: Config, args: Record<string, unknown>): Promise<ToolResult> {
  const limit = Number(args.limit ?? 20);
  const repo = typeof args.repo === "string" ? args.repo : undefined;
  const rows = unwrap(await rpc(config, { op: "deliveries", limit, repo })) as Array<{
    event: string;
  }>;
  const event = typeof args.event === "string" ? args.event : undefined;
  return text(event ? rows.filter((row) => row.event === event) : rows);
}

async function waitTool(config: Config, args: Record<string, unknown>): Promise<ToolResult> {
  if (typeof args.event !== "string") {
    return { content: [{ type: "text", text: "wait needs an event" }], isError: true };
  }
  const seconds = Number(args.timeout ?? 1800);
  const response = await rpc(config, {
    op: "wait",
    request: {
      kind: "event",
      event: args.event,
      repo: typeof args.repo === "string" ? args.repo : undefined,
      match: {},
    },
    timeoutMs: seconds * 1000,
  });
  const body = unwrap(response);
  return response.exitCode === 0
    ? text(body)
    : { content: [{ type: "text", text: JSON.stringify(body) }], isError: true };
}

function text(value: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

function unwrap(response: { ok: boolean; body?: unknown; error?: string }): unknown {
  if (!response.ok) throw new Error(response.error ?? "the daemon refused the request");
  return response.body;
}
