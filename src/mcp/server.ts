import { readFileSync } from "node:fs";
import type { Config } from "../config.ts";
import { errorMessage } from "../util.ts";
import { callTool, TOOLS, type ToolCall } from "./tools.ts";

interface Message {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: any;
}

const SUPPORTED_VERSIONS = new Set(["2024-11-05", "2025-03-26", "2025-06-18"]);
const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

export async function serveMcp(
  config: Config,
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
): Promise<void> {
  let buffer = "";
  input.setEncoding?.("utf8");
  input.on("data", (chunk: string) => {
    buffer += chunk;
    for (let index = buffer.indexOf("\n"); index >= 0; index = buffer.indexOf("\n")) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line) void handleLine(config, line, output);
    }
  });
  await new Promise<void>((resolve) => input.on("end", () => resolve()));
}

async function handleLine(
  config: Config,
  line: string,
  output: NodeJS.WritableStream,
): Promise<void> {
  let message: Message;
  try {
    message = JSON.parse(line);
  } catch {
    write(output, failure(null, PARSE_ERROR, "parse error"));
    return;
  }
  if (typeof message !== "object" || message === null || Array.isArray(message)) {
    write(output, failure(null, INVALID_REQUEST, "invalid request"));
    return;
  }
  if (message.id === undefined) return;
  try {
    const result = await dispatch(config, message);
    write(output, { jsonrpc: "2.0", id: message.id, result });
  } catch (error) {
    const code = error instanceof RpcError ? error.code : INVALID_REQUEST;
    write(output, failure(message.id, code, errorMessage(error)));
  }
}

async function dispatch(config: Config, message: Message): Promise<unknown> {
  switch (message.method) {
    case "initialize":
      return {
        protocolVersion: protocolVersion(message.params?.protocolVersion),
        capabilities: { tools: {} },
        serverInfo: { name: "pollhook", version: version() },
      };
    case "ping":
      return {};
    case "tools/list":
      return { tools: TOOLS };
    case "tools/call":
      return toolCall(config, message.params);
    default:
      throw new RpcError(METHOD_NOT_FOUND, `unknown method ${String(message.method)}`);
  }
}

async function toolCall(config: Config, params: any): Promise<unknown> {
  if (typeof params?.name !== "string") {
    throw new RpcError(INVALID_PARAMS, "tools/call needs a name");
  }
  const args = params.arguments;
  if (args !== undefined && (typeof args !== "object" || Array.isArray(args))) {
    throw new RpcError(INVALID_PARAMS, "tools/call arguments must be an object");
  }
  const call: ToolCall = { name: params.name, arguments: args ?? {} };
  return callTool(config, call);
}

function protocolVersion(requested: unknown): string {
  if (typeof requested === "string" && SUPPORTED_VERSIONS.has(requested)) return requested;
  return "2025-06-18";
}

function version(): string {
  try {
    const raw = readFileSync(new URL("../../package.json", import.meta.url), "utf8");
    return JSON.parse(raw).version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

class RpcError extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

function failure(id: Message["id"], code: number, message: string) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

function write(output: NodeJS.WritableStream, message: unknown): void {
  output.write(`${JSON.stringify(message)}\n`);
}
