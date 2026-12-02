import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { test } from "vitest";
import { fakeApi, tempStateDir } from "./helpers.ts";

interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

const RUNS = "/repos/acme/app/actions/runs?per_page=50";

function run(id: number, status: string, conclusion: string | null) {
  return {
    id,
    name: "CI",
    run_attempt: 1,
    status,
    conclusion,
    head_sha: "abc",
    html_url: "",
  };
}

function cli(
  args: string[],
  configPath: string,
  env: Record<string, string> = {},
): Promise<CliResult> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["src/cli.ts", ...args], {
      cwd: join(import.meta.dirname, ".."),
      env: { ...process.env, POLLHOOK_CONFIG: configPath, ...env },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    const timer = setTimeout(() => child.kill("SIGKILL"), 15_000);
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
}

function writeConfig(stateDir: string): string {
  const path = join(stateDir, "config.json");
  writeFileSync(
    path,
    JSON.stringify({
      repos: [{ repo: "acme/app", events: ["workflow_run"], intervalSeconds: 60 }],
      stateDir,
    }),
  );
  return path;
}

async function withApi(runs: unknown[], body: (env: Record<string, string>) => Promise<void>) {
  const api = await fakeApi({
    "/repos/acme/app": { id: 1, name: "app", full_name: "acme/app", owner: { login: "acme" } },
    "/user": { login: "tiriana", id: 3 },
    [RUNS]: { total_count: runs.length, workflow_runs: runs },
  });
  try {
    await body({ POLLHOOK_TOKEN: "test", POLLHOOK_API_URL: api.url });
  } finally {
    await api.close();
  }
}

test("run waits without a daemon and returns the conclusion", async () => {
  const stateDir = tempStateDir();
  const configPath = writeConfig(stateDir);
  await withApi([run(7, "completed", "success")], async (env) => {
    const finished = await cli(["run", "7"], configPath, env);
    assert.equal(finished.status, 0, finished.stderr);
    assert.equal(JSON.parse(finished.stdout).conclusion, "success");
  });
});

test("a wait that cannot settle exits 8, and leaves no daemon behind", async () => {
  const stateDir = tempStateDir();
  const configPath = writeConfig(stateDir);
  await withApi([run(8, "in_progress", null)], async (env) => {
    const timedOut = await cli(["run", "8", "--timeout", "2s"], configPath, env);

    assert.equal(timedOut.status, 8, timedOut.stderr);
    assert.equal(JSON.parse(timedOut.stdout).reason, "timeout");
    const status = await cli(["daemon", "status"], configPath, env);
    assert.equal(status.status, 2);
    assert.match(status.stderr, /not running/);
  });
});

test("daemon status exits 2 when no daemon is listening", async () => {
  const stateDir = tempStateDir();
  const result = await cli(["daemon", "status"], writeConfig(stateDir));

  assert.equal(result.status, 2);
  assert.match(result.stderr, /not running; start one with `pollhook daemon start`/);
});

test("the SQLite experimental warning is not printed", async () => {
  const stateDir = tempStateDir();
  const result = await cli(["daemon", "status"], writeConfig(stateDir));

  assert.doesNotMatch(result.stderr, /ExperimentalWarning/);
  assert.match(result.stderr, /not running/);
});

test("events lists the catalog without a config", async () => {
  const missing = join(tempStateDir(), "no-such-config.json");
  const result = await cli(["events"], missing);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^workflow_run\t\d+s$/m);
});

test("a non-numeric pull request number and an overflowing timeout fail fast", async () => {
  const stateDir = tempStateDir();
  const configPath = writeConfig(stateDir);

  const badPr = await cli(["pr", "abc", "--until", "merged"], configPath);
  assert.equal(badPr.status, 2);
  assert.match(badPr.stderr, /pull request number must be a positive integer/);

  const badTimeout = await cli(["run", "7", "--timeout", "1000000h"], configPath);
  assert.equal(badTimeout.status, 2);
  assert.match(badTimeout.stderr, /between 1s and 24h/);
});

test("a first-time user is guided from no config to a valid one", async () => {
  const stateDir = tempStateDir();
  const path = join(stateDir, "fresh", "config.json");

  const missing = await cli(["daemon", "status"], path);
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /pollhook daemon init/);

  const init = await cli(["daemon", "init", "--config", path, "--repo", "acme/app"], path);
  assert.equal(init.status, 0, init.stderr);

  const check = await cli(["config", "check"], path);
  assert.equal(check.status, 0, check.stderr);
  assert.match(check.stdout, /acme\/app/);
  assert.match(check.stdout, /workflow_run\s+every\s+60s\s+fixed/);
});
