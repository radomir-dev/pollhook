import type { Config } from "../config.ts";
import { EVENTS_DOC_URL } from "../config/help.ts";
import { ADAPTERS, IMPLEMENTED_EVENTS } from "../registry.ts";
import { resolveToken } from "../github.ts";
import type { EventName } from "../types.ts";
import type { WaitRequest } from "../waits.ts";
import {
  parseDuration,
  positionals,
  positiveInteger,
  required,
  valueFlag,
  values,
} from "./args.ts";
import { waitLocally } from "./local-waits.ts";
import { rpc, type RpcResponse } from "./rpc.ts";
import { USAGE } from "./usage.ts";

type Handler = (config: Config, args: string[]) => Promise<number>;
type Until = "merged" | "closed" | "reviewed" | "conflict";

const UNTIL = new Set(["merged", "closed", "reviewed", "conflict"]);

const handlers: Record<string, Handler> = {
  events: eventsCommand,
  deliveries: deliveriesCommand,
  run: runCommand,
  checks: checksCommand,
  pr: prCommand,
  pages: pagesCommand,
  wait: waitCommand,
  cleanup: cleanupCommand,
  poke: pokeCommand,
};

export async function dispatchCommand(
  config: Config,
  command: string,
  args: string[],
): Promise<number> {
  const handler = handlers[command];
  if (!handler) {
    process.stderr.write(`unknown command ${command}\n\n${USAGE}`);
    return 2;
  }
  return handler(config, args);
}

export function eventsCommand(): Promise<number> {
  for (const event of IMPLEMENTED_EVENTS) {
    process.stdout.write(`${event}\t${ADAPTERS[event].intervalFloorMs / 1000}s\n`);
  }
  process.stderr.write(`what each event reports: ${EVENTS_DOC_URL}\n`);
  return Promise.resolve(0);
}

async function deliveriesCommand(config: Config, args: string[]): Promise<number> {
  const body = unwrap(
    await rpc(config, {
      op: "deliveries",
      limit: Number(valueFlag(args, "--limit") ?? 20),
      repo: valueFlag(args, "--repo"),
    }),
  ) as unknown[];
  for (const delivery of body) process.stdout.write(`${JSON.stringify(delivery)}\n`);
  return 0;
}

async function runCommand(config: Config, args: string[]): Promise<number> {
  const id = required(positionals(args)[0], "run id");
  const request: WaitRequest = { kind: "run", repo: repoFor(config, args), id };
  return finishWait(await waitFor(config, request, args));
}

async function checksCommand(config: Config, args: string[]): Promise<number> {
  const pr = positiveInteger(
    required(positionals(args)[0], "pull request number"),
    "pull request number",
  );
  const request: WaitRequest = { kind: "checks", repo: repoFor(config, args), pr };
  return finishWait(await waitFor(config, request, args));
}

async function prCommand(config: Config, args: string[]): Promise<number> {
  const pr = positiveInteger(
    required(positionals(args)[0], "pull request number"),
    "pull request number",
  );
  const request: WaitRequest = {
    kind: "pr",
    repo: repoFor(config, args),
    pr,
    until: untilFlag(args),
  };
  return finishWait(await waitFor(config, request, args));
}

async function pagesCommand(config: Config, args: string[]): Promise<number> {
  const sha = required(positionals(args)[0], "commit sha");
  const request: WaitRequest = { kind: "pages", repo: repoFor(config, args), sha };
  return finishWait(await waitFor(config, request, args));
}

async function waitCommand(config: Config, args: string[]): Promise<number> {
  const event = valueFlag(args, "--event") as EventName | undefined;
  if (!event) throw new Error("--event is required");
  const request: WaitRequest = {
    kind: "event",
    repo: valueFlag(args, "--repo") ?? repoFor(config, args),
    event,
    match: parseMatches(args),
  };
  return finishWait(await waitFor(config, request, args));
}

async function pokeCommand(config: Config, args: string[]): Promise<number> {
  unwrap(await rpc(config, { op: "poke", repo: valueFlag(args, "--repo") }));
  return 0;
}

function cleanupCommand(): Promise<number> {
  process.stdout.write("pollhook creates no GitHub webhooks; nothing to clean up\n");
  return Promise.resolve(0);
}

function untilFlag(args: string[]): Until {
  const until = valueFlag(args, "--until");
  if (!until || !UNTIL.has(until)) {
    throw new Error("--until must be one of merged, closed, reviewed, conflict");
  }
  return until as Until;
}

function parseMatches(args: string[]): Record<string, string> {
  const match: Record<string, string> = {};
  for (const pair of values(args, "--match")) {
    const [key, ...rest] = pair.split("=");
    if (!key || rest.length === 0) throw new Error(`--match must look like key=value, got ${pair}`);
    match[key] = rest.join("=");
  }
  return match;
}

async function waitFor(config: Config, request: WaitRequest, args: string[]) {
  resolveToken();
  return waitLocally(config, request, parseDuration(valueFlag(args, "--timeout"), 30 * 60_000));
}

function finishWait(outcome: { exitCode: number; body: Record<string, unknown> }): number {
  process.stdout.write(`${JSON.stringify(outcome.body)}\n`);
  return outcome.exitCode;
}

function unwrap(response: RpcResponse): any {
  if (!response.ok) throw new Error(response.error ?? "request failed");
  return response.body;
}

function repoFor(config: Config, args: string[]): string {
  const explicit = valueFlag(args, "--repo");
  if (explicit) return explicit;
  if (config.repos.length === 1) return config.repos[0]!.repo;
  throw new Error("multiple repositories configured: pass --repo");
}
