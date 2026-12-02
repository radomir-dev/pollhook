import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";
import { test } from "vitest";
import { StateStore } from "../src/db.ts";
import { tempStateDir } from "./helpers.ts";

test("recording the same delivery twice yields one row", () => {
  const db = new StateStore(":memory:");
  const first = db.recordDelivery(
    "acme/app",
    "workflow_run",
    "in_progress",
    "1",
    "1:in_progress:null",
    {
      action: "in_progress",
    },
  );
  const duplicate = db.recordDelivery(
    "acme/app",
    "workflow_run",
    "in_progress",
    "1",
    "1:in_progress:null",
    {
      action: "in_progress",
    },
  );
  const completed = db.recordDelivery(
    "acme/app",
    "workflow_run",
    "completed",
    "1",
    "1:completed:success",
    {
      action: "completed",
    },
  );
  assert.ok(first);
  assert.equal(duplicate, null);
  assert.ok(completed);
  assert.equal(db.countDeliveries(), 2);
  db.close();
});

test("snapshots round-trip and list newest first", () => {
  const db = new StateStore(":memory:");
  db.putSnapshot("acme/app", "pull_request", "1", "open", { number: 1 });
  db.putSnapshot("acme/app", "pull_request", "2", "open", { number: 2 });
  assert.deepEqual(db.getSnapshot("acme/app", "pull_request", "1")?.data, { number: 1 });
  const rows = db.listSnapshots("acme/app", "pull_request");
  assert.equal(rows.length, 2);
  assert.equal(rows[0]!.key, "2");
  assert.equal(db.getSnapshot("acme/app", "pull_request", "9"), null);
  db.close();
});

test("deliveries survive a reopen and are not re-recorded", () => {
  const dir = tempStateDir();
  const path = join(dir, "state.db");
  const state = "1:completed:success";
  const first = new StateStore(path);
  assert.ok(
    first.recordDelivery("acme/app", "workflow_run", "completed", "7", state, {
      action: "completed",
    }),
  );
  first.close();

  const second = new StateStore(path);
  const repeated = second.recordDelivery("acme/app", "workflow_run", "completed", "7", state, {
    action: "completed",
  });
  assert.equal(repeated, null);
  assert.equal(second.countDeliveries(), 1);
  second.close();
});

test("a second writer waits for a short transaction instead of failing", async () => {
  const path = join(tempStateDir(), "state.db");
  const first = new StateStore(path);
  const second = new StateStore(path);
  const holder = spawn(process.execPath, [
    "-e",
    `const { DatabaseSync } = require("node:sqlite");
     const db = new DatabaseSync(${JSON.stringify(path)});
     db.exec("begin immediate");
     setTimeout(() => { db.exec("rollback"); db.close(); }, 300);`,
  ]);
  await new Promise((resolve) => setTimeout(resolve, 100));
  try {
    assert.ok(
      second.recordDelivery("acme/app", "workflow_run", "completed", "7", "state", {
        action: "completed",
      }),
      "the second connection waits out the busy timeout",
    );
  } finally {
    await new Promise((resolve) => holder.on("close", resolve));
    first.close();
    second.close();
  }
});

test("the database file is private and busy_timeout is set", () => {
  const path = join(tempStateDir(), "state.db");
  const db = new StateStore(path);
  try {
    const timeout = db.db.prepare("pragma busy_timeout").get() as { timeout: number };
    assert.equal(timeout.timeout, 5000);
    if (process.platform !== "win32") {
      assert.equal(statSync(path).mode & 0o777, 0o600);
    }
  } finally {
    db.close();
  }
});
