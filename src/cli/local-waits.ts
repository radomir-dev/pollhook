import { join } from "node:path";
import type { Config } from "../config.ts";
import { StateStore } from "../db.ts";
import { GitHub, resolveToken } from "../github.ts";
import { Poller } from "../poller.ts";
import type { EventName } from "../types.ts";
import { resolveWait, type WaitOutcome, type WaitRequest } from "../waits.ts";

const CHECK_MS = 250;
const FALLBACK_INTERVAL_MS = 60_000;

export async function waitLocally(
  config: Config,
  request: WaitRequest,
  timeoutMs: number,
): Promise<WaitOutcome> {
  const db = new StateStore(join(config.stateDir, "state.db"));
  const gh = new GitHub(resolveToken(), db, process.env.POLLHOOK_API_URL);
  const poller = new Poller(
    pollingPlan(config, request),
    db,
    gh,
    (repo, event, action, key, payload, state) => {
      db.recordDelivery(repo, event, action, key, state, payload);
    },
  );
  poller.start();
  const deadline = Date.now() + timeoutMs;
  try {
    for (;;) {
      const outcome = resolveWait(db, request);
      if (outcome) return outcome;
      if (Date.now() >= deadline) return { exitCode: 8, body: { reason: "timeout" } };
      await pause(CHECK_MS);
    }
  } finally {
    poller.stop();
    db.close();
  }
}

function pollingPlan(config: Config, request: WaitRequest): Config {
  const known = config.repos.find((entry) => entry.repo === request.repo);
  if (known) return { ...config, repos: [known], orgs: [] };
  return {
    ...config,
    repos: [
      {
        repo: request.repo!,
        events: eventsFor(request),
        intervalMs: FALLBACK_INTERVAL_MS,
        checkRefLimit: 5,
      },
    ],
    orgs: [],
  };
}

function eventsFor(request: WaitRequest): EventName[] {
  switch (request.kind) {
    case "run":
      return ["workflow_run"];
    case "checks":
      return ["pull_request", "check_run"];
    case "pr":
      return request.until === "reviewed"
        ? ["pull_request", "pull_request_review"]
        : ["pull_request"];
    case "pages":
      return ["page_build"];
    case "event":
      return [request.event];
  }
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
