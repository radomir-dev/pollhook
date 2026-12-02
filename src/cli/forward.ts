import { parseConfig, type Config } from "../config.ts";
import { StateStore } from "../db.ts";
import { postDelivery } from "../delivery.ts";
import { GitHub, resolveToken } from "../github.ts";
import { Poller } from "../poller.ts";
import { implementedEvents } from "../registry.ts";
import type { EventName, GithubClient } from "../types.ts";
import { errorMessage } from "../util.ts";
import { parseFlags, usageError } from "./forward-flags.ts";

const DEFAULT_INTERVAL_SECONDS = 10;
const PRUNE_MS = 7 * 24 * 60 * 60 * 1000;
const PRUNE_INTERVAL_MS = 10 * 60 * 1000;
const HOST_PATTERN =
  /^(?:\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*)(?::(\d{1,5}))?$/;
const PING = { zen: "pollhook: webhook deliveries without webhooks", hook_id: null };

export interface ForwardRequest {
  config: Config;
  host?: string;
}

export interface ForwardOptions {
  gh?: GithubClient;
  out?: NodeJS.WritableStream;
  err?: NodeJS.WritableStream;
  signal?: AbortSignal;
}

export function isForwardInvocation(argv: string[]): boolean {
  const [first] = argv;
  return first !== undefined && first.startsWith("-") && first !== "--help" && first !== "-h";
}

export function forwardRequest(argv: string[]): ForwardRequest {
  const flags = parseFlags(argv);
  const repo = flags.get("repo");
  const org = flags.get("org");
  if (repo && org) usageError("pass either --repo or --org, not both");
  const target = repo ?? org;
  if (!target) usageError("--repo OWNER/NAME (or --org NAME) is required");
  const scope = org ? "org" : "repo";
  const events = forwardEvents(flags.get("events"), scope);
  const intervalSeconds = interval(flags.get("interval"));
  const config = parseConfig(
    {
      ...(repo ? { repos: [{ repo, events, intervalSeconds }] } : {}),
      ...(org ? { orgs: [{ org, events, intervalSeconds }] } : {}),
      ...(flags.get("url") ? { deliver: deliverConfig(flags) } : {}),
    },
    "the command line",
  );
  const host = flags.get("github-host");
  if (host) validateHost(host);
  return { config, ...(host ? { host } : {}) };
}

function forwardEvents(value: string | undefined, scope: "repo" | "org"): EventName[] {
  const supported = implementedEvents(scope);
  if (!value) usageError("--events is required; use * for every supported event");
  if (value.trim() === "*") return supported;
  const events = value
    .split(",")
    .map((event) => event.trim())
    .filter(Boolean);
  for (const event of events) {
    if (!supported.includes(event as EventName)) {
      usageError(
        `event "${event}" is unavailable for ${scope} targets; supported: ${supported.join(", ")}`,
      );
    }
  }
  return events as EventName[];
}

function interval(value: string | undefined): number {
  if (!value) return DEFAULT_INTERVAL_SECONDS;
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) usageError("--interval must be seconds");
  return seconds;
}

function deliverConfig(flags: Map<string, string>): { url: string; secret?: string } {
  const secret = flags.get("secret");
  return { url: flags.get("url")!, ...(secret ? { secret } : {}) };
}

export async function runForward(
  request: ForwardRequest,
  options: ForwardOptions = {},
): Promise<number> {
  const out = options.out ?? process.stdout;
  const err = options.err ?? process.stderr;
  const db = new StateStore(":memory:");
  const prune = setInterval(() => db.prune(PRUNE_MS), PRUNE_INTERVAL_MS);
  prune.unref();
  const deliver = request.config.deliver;
  const send = (event: string, id: string, payload: Record<string, unknown>) => {
    if (!deliver) {
      out.write(`${JSON.stringify(payload)}\n`);
    } else {
      void postDelivery({ id, event, payload }, deliver).catch((error) =>
        err.write(`[LOG] delivery failed: ${errorMessage(error)}\n`),
      );
    }
    err.write(`[LOG] received event "${event}"\n`);
  };
  try {
    await send("ping", "ping", PING);
    const gh = options.gh ?? new GitHub(resolveToken(), db, apiUrl(request.host));
    const poller = new Poller(
      request.config,
      db,
      gh,
      (repo, event, action, key, payload, state) => {
        const delivery = db.recordDelivery(repo, event, action, key, state, payload);
        if (!delivery) return;
        send(event, delivery.id, delivery.payload);
      },
    );
    poller.start();
    return await new Promise<number>((resolve) => {
      let stopped = false;
      const stop = () => {
        if (stopped) return;
        stopped = true;
        clearInterval(prune);
        poller.stop();
        db.close();
        resolve(0);
      };
      if (options.signal?.aborted) return void stop();
      if (options.signal) {
        options.signal.addEventListener("abort", stop, { once: true });
        return;
      }
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
  } catch (error) {
    clearInterval(prune);
    db.close();
    throw error;
  }
}

function validateHost(host: string): void {
  const match = HOST_PATTERN.exec(host);
  if (!match) usageError(`--github-host must be a hostname or IP address, got ${host}`);
  const port = match[1];
  if (port && Number(port) > 65535) usageError(`--github-host port must be at most 65535`);
}

function apiUrl(host?: string): string {
  if (!host || host === "github.com")
    return process.env.POLLHOOK_API_URL ?? "https://api.github.com";
  validateHost(host);
  return `https://${host}/api/v3`;
}
