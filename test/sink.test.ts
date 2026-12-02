import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "vitest";
import { parseConfig, type Config } from "../src/config.ts";
import { startDaemon } from "../src/daemon.ts";
import type { GetResult } from "../src/types.ts";
import { FakeGitHub, rpcTo, tempStateDir } from "./helpers.ts";

const RUNS = "/repos/acme/app/actions/runs?per_page=50";

class MovingRun extends FakeGitHub {
  private calls = 0;
  private readonly sightings: Array<"in_progress" | "completed">;

  constructor(sightings: Array<"in_progress" | "completed">) {
    super({});
    this.sightings = sightings;
  }

  override async get<T>(path: string): Promise<GetResult<T>> {
    if (path !== RUNS) return super.get<T>(path);
    const sighting = this.sightings[Math.min(this.calls, this.sightings.length - 1)]!;
    this.calls += 1;
    return {
      notModified: false,
      data: { workflow_runs: [run(sighting)] } as T,
    };
  }
}

function run(sighting: "in_progress" | "completed") {
  return {
    id: 7,
    name: "CI",
    run_attempt: 1,
    status: sighting === "completed" ? "completed" : "in_progress",
    conclusion: sighting === "completed" ? "success" : null,
    head_sha: "abc",
    html_url: "https://github.com/acme/app/actions/runs/7",
  };
}

function configFor(stateDir: string, deliver: Config["deliver"]): Config {
  return {
    repos: [{ repo: "acme/app", events: ["workflow_run"], intervalMs: 5_000, checkRefLimit: 5 }],
    orgs: [],
    stateDir,
    ...(deliver ? { deliver } : {}),
  };
}

interface Sink {
  url: string;
  bodies: any[];
  close(): Promise<void>;
}

async function sink(status = 204): Promise<Sink> {
  const bodies: any[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => (body += chunk));
    request.on("end", () => {
      bodies.push({ body: JSON.parse(body), headers: request.headers });
      response.writeHead(status).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/hook`,
    bodies,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function pollAndPoke(socket: string): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 250));
  await rpcTo(socket, { op: "poke" });
}

test("a sink receives the delivery in the GitHub payload shape", async () => {
  const stateDir = tempStateDir();
  const target = await sink();
  const daemon = await startDaemon(configFor(stateDir, { url: target.url }), {
    gh: new MovingRun(["in_progress", "completed"]),
    socketPath: join(stateDir, "test.sock"),
    watch: false,
  });
  try {
    await pollAndPoke(daemon.socketPath);
    await until(() => target.bodies.length > 0);

    const [posted] = target.bodies;
    assert.equal(posted.body.workflow_run.id, 7);
    assert.equal(posted.headers["x-github-event"], "workflow_run");
    const status = await rpcTo(daemon.socketPath, { op: "status" });
    assert.equal(status.body.deliver.url, target.url);
    assert.equal(status.body.deliver.failures, 0);
    assert.ok(status.body.deliver.lastSuccessAt);
  } finally {
    await daemon.close();
    await target.close();
  }
});

test("a sink named for other events never sees this one", async () => {
  const stateDir = tempStateDir();
  const target = await sink();
  const daemon = await startDaemon(configFor(stateDir, { url: target.url, events: ["push"] }), {
    gh: new MovingRun(["in_progress", "completed"]),
    socketPath: join(stateDir, "test.sock"),
    watch: false,
  });
  try {
    await pollAndPoke(daemon.socketPath);
    await new Promise((resolve) => setTimeout(resolve, 1200));

    assert.deepEqual(target.bodies, [], "an event outside the filter is not posted");
  } finally {
    await daemon.close();
    await target.close();
  }
});

test("a sink that rejects is reported in status instead of disappearing", async () => {
  const stateDir = tempStateDir();
  const target = await sink(404);
  const daemon = await startDaemon(configFor(stateDir, { url: target.url }), {
    gh: new MovingRun(["in_progress", "completed"]),
    socketPath: join(stateDir, "test.sock"),
    watch: false,
  });
  try {
    await pollAndPoke(daemon.socketPath);
    await until(() => target.bodies.length > 0);

    const status = await waitForFailures(daemon.socketPath);
    assert.equal(status.failures, 1);
    assert.match(status.lastError, /rejected with 404/);
  } finally {
    await daemon.close();
    await target.close();
  }
});

test("the config rejects a sink filter it cannot honour", () => {
  const base = { repos: [{ repo: "acme/app" }], stateDir: "/tmp/x" };

  assert.throws(
    () =>
      parseConfig({ ...base, deliver: { url: "http://127.0.0.1:1/hook", events: ["nope"] } }, "t"),
    /cannot be delivered/,
  );
  assert.throws(
    () =>
      parseConfig(
        { ...base, deliver: { url: "http://127.0.0.1:1/hook", repos: ["no-slash"] } },
        "t",
      ),
    /must look like owner\/name/,
  );
  const parsed = parseConfig(
    { ...base, deliver: { url: "http://127.0.0.1:1/hook", repos: ["acme/app", "acme/app"] } },
    "t",
  );
  assert.deepEqual(parsed.deliver?.repos, ["acme/app"], "duplicate filters collapse");
});

async function waitForFailures(socket: string): Promise<{ failures: number; lastError: string }> {
  let last: any;
  await until(async () => {
    last = (await rpcTo(socket, { op: "status" })).body.deliver;
    return last.failures > 0;
  });
  return last;
}

async function until(predicate: () => boolean | Promise<boolean>, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error("timed out waiting for the sink");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
