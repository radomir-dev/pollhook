import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { test } from "vitest";
import type { Config } from "../src/config.ts";
import { startDaemon, socketPathFor } from "../src/daemon.ts";
import { StateStore } from "../src/db.ts";
import { FakeGitHub, rpcTo, tempStateDir } from "./helpers.ts";

function configFor(stateDir: string): Config {
  return {
    repos: [{ repo: "acme/app", events: ["workflow_run"], intervalMs: 60_000, checkRefLimit: 5 }],
    orgs: [],
    stateDir,
  };
}

async function withDaemon(run: (socketPath: string) => Promise<void>): Promise<void> {
  const stateDir = tempStateDir();
  const daemon = await startDaemon(configFor(stateDir), {
    gh: new FakeGitHub({}),
    socketPath: join(stateDir, "pollhook.sock"),
    watch: false,
  });
  try {
    await run(daemon.socketPath);
    const status = await rpcTo(daemon.socketPath, { op: "status" });
    assert.equal(status.ok, true, "the daemon is still answering");
  } finally {
    await daemon.close();
  }
}

test("a wait for an event without a match object times out instead of crashing the daemon", async () => {
  await withDaemon(async (socketPath) => {
    const reply = await rpcTo(socketPath, {
      op: "wait",
      timeoutMs: 300,
      request: { kind: "event", event: "push" },
    });

    assert.equal(reply.exitCode, 8);
  });
});

test("an unknown wait kind is rejected with an error", async () => {
  await withDaemon(async (socketPath) => {
    const reply = await rpcTo(socketPath, { op: "wait", request: { kind: "nonsense" } });

    assert.equal(reply.ok, false);
    assert.match(reply.error, /unknown wait kind nonsense/);
  });
});

test("a request that throws inside the daemon is answered with an error", async () => {
  await withDaemon(async (socketPath) => {
    const reply = await rpcTo(socketPath, null);

    assert.equal(reply.ok, false);
    assert.match(reply.error, /request failed/);
  });
});

test("each state directory gets its own socket path", () => {
  const first = socketPathFor(configFor("/tmp/one"));
  const second = socketPathFor(configFor("/tmp/two"));

  assert.notEqual(first, second);
  assert.match(first, /pollhook-[0-9a-f]{8}\.sock$/);
});

test("the socket is private to the user", async () => {
  const stateDir = tempStateDir();
  const daemon = await startDaemon(configFor(stateDir), {
    gh: new FakeGitHub({}),
    socketPath: join(stateDir, "private.sock"),
    watch: false,
  });
  try {
    if (process.platform !== "win32") {
      assert.equal(statSync(daemon.socketPath).mode & 0o777, 0o600);
    }
  } finally {
    await daemon.close();
  }
});

test("an oversized request line is rejected and the daemon keeps serving", async () => {
  await withDaemon(async (socketPath) => {
    const reply = await new Promise<string>((resolve) => {
      const socket = connect(socketPath);
      let buffer = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk: string) => (buffer += chunk));
      socket.on("close", () => resolve(buffer));
      socket.on("error", () => {});
      socket.write("x".repeat(2 * 1024 * 1024));
    });

    assert.match(reply, /request line too long/);
    const status = await rpcTo(socketPath, { op: "status" });
    assert.equal(status.ok, true);
  });
});

test("delivery limits are clamped and a negative wait times out at once", async () => {
  const stateDir = tempStateDir();
  const daemon = await startDaemon(configFor(stateDir), {
    gh: new FakeGitHub({}),
    socketPath: join(stateDir, "clamp.sock"),
    watch: false,
  });
  try {
    const db = new StateStore(join(stateDir, "state.db"));
    for (const key of ["1", "2", "3"]) db.recordDelivery("acme/app", "push", null, key, key, {});
    db.close();

    const negative = await rpcTo(daemon.socketPath, { op: "deliveries", limit: -1 });
    assert.equal(negative.body.length, 1, "a negative limit means the minimum, not everything");

    const missing = await rpcTo(daemon.socketPath, { op: "deliveries", limit: Number.NaN });
    assert.equal(missing.body.length, 3, "NaN falls back to the default");

    const timeout = await rpcTo(daemon.socketPath, {
      op: "wait",
      timeoutMs: -1,
      request: { kind: "event", event: "issues", repo: "acme/app", match: {} },
    });
    assert.equal(timeout.exitCode, 8);
  } finally {
    await daemon.close();
  }
});
