import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "../config.ts";
import { configPath } from "../config.ts";
import { startDaemon, socketPathFor } from "../daemon.ts";
import { sleep } from "../util.ts";
import { parseDuration, positionals, valueFlag } from "./args.ts";
import { rpc } from "./rpc.ts";
import { DaemonUnreachable, connectSocket } from "./socket.ts";
import { USAGE } from "./usage.ts";

const START_TIMEOUT_MS = 5000;
const START_POLL_MS = 100;
const IDLE_EXIT = "30m";

export async function runDaemonCommand(config: Config, args: string[]): Promise<number> {
  const sub = positionals(args)[0] ?? "run";
  switch (sub) {
    case "run":
      return runForeground(config, args);
    case "start":
      return startBackground(config);
    case "stop":
      return stopDaemon(config);
    case "status":
      return statusCommand(config, args);
    default:
      process.stderr.write(`unknown daemon command ${sub}\n\n${USAGE}`);
      return 2;
  }
}

async function runForeground(config: Config, args: string[]): Promise<number> {
  const idle = valueFlag(args, "--idle-exit");
  const daemon = await startDaemon(config, {
    idleExitMs: idle ? parseDuration(idle, 0) : undefined,
  });
  await daemon.closed;
  return 0;
}

async function startBackground(config: Config): Promise<number> {
  if (await socketAlive(config)) {
    process.stdout.write(`pollhook is already running (socket ${socketPathFor(config)})\n`);
    return 0;
  }
  mkdirSync(config.stateDir, { recursive: true, mode: 0o700 });
  const logPath = join(config.stateDir, "daemon.log");
  const log = openSync(logPath, "a", 0o600);
  const child = spawn(
    process.execPath,
    [...process.execArgv, process.argv[1]!, "daemon", "run", "--idle-exit", IDLE_EXIT],
    {
      detached: true,
      stdio: ["ignore", log, log],
      env: { ...process.env, POLLHOOK_CONFIG: configPath() },
    },
  );
  child.unref();
  closeSync(log);
  await waitForSocket(config, logPath);
  process.stdout.write(`started pollhook (pid ${child.pid}, log ${logPath})\n`);
  return 0;
}

async function stopDaemon(config: Config): Promise<number> {
  try {
    await rpc(config, { op: "stop" });
  } catch (error) {
    if (!(error instanceof DaemonUnreachable)) throw error;
    process.stdout.write("pollhook is not running\n");
    return 0;
  }
  process.stdout.write("stopped pollhook\n");
  return 0;
}

async function statusCommand(config: Config, args: string[]): Promise<number> {
  const body = await rpc(config, { op: "status" }).catch((error) => {
    if (error instanceof DaemonUnreachable) {
      throw new Error(`pollhook is not running; start one with \`pollhook daemon start\``);
    }
    throw error;
  });
  if (!body.ok) throw new Error(body.error ?? "status failed");
  if (args.includes("--json")) process.stdout.write(`${JSON.stringify(body.body)}\n`);
  else printStatus(body.body);
  return 0;
}

function printStatus(body: any): void {
  for (const repo of body.repos) {
    const error = repo.lastError ? `  error=${repo.lastError}` : "";
    const degraded = repo.degraded?.length
      ? `  degraded=${repo.degraded.map((item: any) => item.event).join(",")}`
      : "";
    process.stdout.write(
      `${repo.repo}  events=${repo.events.length}  last_poll=${repo.lastPollAt ?? "-"}  next_poll=${repo.nextPollAt ?? "-"}  last_event=${repo.lastEventAt ?? "-"}${error}${degraded}\n`,
    );
  }
  if (body.deliver) {
    const failing = body.deliver.failures
      ? `  failures=${body.deliver.failures}  last_error=${body.deliver.lastError}`
      : "";
    const accepted = body.deliver.lastSuccessAt
      ? `  last_success=${body.deliver.lastSuccessAt}`
      : "";
    process.stdout.write(`sink ${body.deliver.url}${accepted}${failing}\n`);
  }
  if (body.quota) {
    process.stdout.write(
      `quota ${body.quota.remaining}/${body.quota.limit} remaining, resets ${body.quota.resetAt ?? "-"}\n`,
    );
  }
  process.stdout.write(
    `deliveries ${body.deliveries}, waiters ${body.waiters}, streams ${body.streams ?? 0}, pid ${body.pid}\n`,
  );
}

async function socketAlive(config: Config): Promise<boolean> {
  try {
    const socket = await connectSocket(socketPathFor(config));
    socket.destroy();
    return true;
  } catch {
    return false;
  }
}

async function waitForSocket(config: Config, logPath: string): Promise<void> {
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(START_POLL_MS);
    if (await socketAlive(config)) return;
  }
  throw new Error(`the daemon did not come up within ${START_TIMEOUT_MS / 1000}s; see ${logPath}`);
}
