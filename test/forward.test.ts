import assert from "node:assert/strict";
import { test } from "vitest";
import { parseConfig, type Config } from "../src/config.ts";
import { forwardRequest, runForward } from "../src/cli/forward.ts";
import { implementedEvents } from "../src/registry.ts";
import type { GetResult } from "../src/types.ts";
import { FakeGitHub, tempStateDir } from "./helpers.ts";

const RUNS = "/repos/acme/app/actions/runs?per_page=50";

function run(conclusion: "in_progress" | "success") {
  return {
    total_count: 1,
    workflow_runs: [
      {
        id: 42,
        run_attempt: 1,
        status: conclusion === "success" ? "completed" : "in_progress",
        conclusion: conclusion === "success" ? "success" : null,
        name: "ci",
        head_sha: "abc",
        updated_at: "2026-11-27T10:00:05Z",
        run_started_at: "2026-11-27T10:00:00Z",
      },
    ],
  };
}

class SightingGitHub extends FakeGitHub {
  private calls = 0;
  private readonly sightings: unknown[];

  constructor(sightings: unknown[]) {
    super({});
    this.sightings = sightings;
  }

  override async get<T>(path: string): Promise<GetResult<T>> {
    if (path !== RUNS) return super.get<T>(path);
    const data = this.sightings[Math.min(this.calls, this.sightings.length - 1)];
    this.calls += 1;
    return { notModified: false, data: data as T };
  }
}

function config(): Config {
  return parseConfig(
    {
      repos: [{ repo: "acme/app", events: ["workflow_run"], intervalSeconds: 5 }],
      stateDir: tempStateDir(),
    },
    "test",
  );
}

test("forward takes the gh webhook forward flags in both spellings", () => {
  const short = forwardRequest([
    "-E",
    "workflow_run",
    "-R",
    "acme/app",
    "-U",
    "http://127.0.0.1:9000/hook",
    "-S",
    "s3cret",
  ]);
  assert.deepEqual(
    short.config.repos.map((repo) => repo.repo),
    ["acme/app"],
  );
  assert.equal(short.config.repos[0]!.intervalMs, 10_000);
  assert.deepEqual(short.config.deliver, { url: "http://127.0.0.1:9000/hook", secret: "s3cret" });

  const long = forwardRequest([
    "--events=issues,push",
    "--repo=acme/app",
    "--interval=30",
    "--github-host=ghe.example.com",
  ]);
  assert.deepEqual(long.config.repos[0]!.events, ["issues", "push"]);
  assert.equal(long.config.repos[0]!.intervalMs, 30_000);
  assert.equal(long.host, "ghe.example.com");
});

test("forward resolves an organisation target and the * wildcard", () => {
  const request = forwardRequest(["-E", "*", "-O", "acme"]);
  assert.deepEqual(request.config.orgs[0]!.events, implementedEvents("org"));
  assert.equal(request.config.repos.length, 0);
});

test("forward rejects what gh would reject, with a usage hint", () => {
  for (const argv of [
    ["-R", "acme/app"],
    ["-E", "workflow_run"],
    ["-E", "workflow_run", "-R", "acme/app", "-O", "acme"],
    ["-E", "not_an_event", "-R", "acme/app"],
    ["-E", "workflow_run", "-R", "acme/app", "--wat"],
  ]) {
    assert.throws(() => forwardRequest(argv), /pollhook -E <events>/);
  }
});

test("forward prints the payloads and a ping, and keeps the log on stderr", async () => {
  const stdout = sink();
  const stderr = sink();
  const gh = new SightingGitHub([run("in_progress"), run("success")]);
  const { lines, stderr: log } = await drain(gh, stdout, stderr, () =>
    stdout.text().includes("workflow_run"),
  );

  assert.equal(lines[0].zen, "pollhook: webhook deliveries without webhooks");
  assert.equal(lines[1].workflow_run.id, 42);
  assert.match(log, /\[LOG\] received event "ping"/);
  assert.match(log, /\[LOG\] received event "workflow_run"/);
});

test("forward primes silently: nothing is reported before it starts", async () => {
  const gh = new SightingGitHub([run("success")]);
  const { lines } = await drain(gh, sink(), sink());

  assert.deepEqual(
    lines.map((line) => line.workflow_run?.id),
    [undefined],
    "a run that finished before the start is never reported",
  );
});

async function drain(
  gh: FakeGitHub,
  stdout: ReturnType<typeof sink>,
  stderr: ReturnType<typeof sink>,
  until?: () => boolean,
): Promise<{ lines: any[]; stderr: string }> {
  const controller = new AbortController();
  const done = runForward(
    { config: config() },
    { gh, out: stdout, err: stderr, signal: controller.signal },
  );
  await (until ? untilTrue(until) : pause(9000));
  controller.abort();
  await done;
  return {
    lines: stdout
      .text()
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line)),
    stderr: stderr.text(),
  };
}

function sink() {
  const chunks: string[] = [];
  return {
    write: (chunk: string) => {
      chunks.push(chunk);
      return true;
    },
    text: () => chunks.join(""),
  } as unknown as NodeJS.WritableStream & { text(): string };
}

async function untilTrue(predicate: () => boolean, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for the first delivery");
    await pause(25);
  }
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
