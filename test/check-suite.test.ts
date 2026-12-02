import assert from "node:assert/strict";
import { test } from "vitest";
import { checkSuite } from "../src/adapters/check-suite.ts";
import { StateStore } from "../src/db.ts";
import { emitFor, FakeGitHub } from "./helpers.ts";

const SUITES = "/repos/acme/app/commits/abc/check-suites?per_page=100";

function suite(status: string, conclusion: string | null, updatedAt: string) {
  return { id: 5, status, conclusion, updated_at: updatedAt };
}

test("check_suite emits requested while pending and completed once", async () => {
  const db = new StateStore(":memory:");
  const gh = new FakeGitHub({
    [SUITES]: { total_count: 1, check_suites: [suite("queued", null, "t1")] },
  });
  const state = emitFor(db, "acme/app");
  const poll = () =>
    checkSuite.poll({
      repo: "acme/app",
      refs: ["abc"],
      db,
      durations: db.durations,
      gh,
      emit: state.emit,
    });

  await poll();
  gh.respond(SUITES, { total_count: 1, check_suites: [suite("completed", "success", "t2")] });
  await poll();
  await poll();

  assert.deepEqual(
    state.deliveries.map((delivery) => delivery.action),
    ["requested", "completed"],
  );
  assert.equal(state.deliveries[0]!.key, "5");
  db.close();
});

test("check_suite does not poll without a ref", async () => {
  const db = new StateStore(":memory:");
  const gh = new FakeGitHub({});
  const state = emitFor(db, "acme/app");

  await checkSuite.poll({
    repo: "acme/app",
    refs: [],
    db,
    durations: db.durations,
    gh,
    emit: state.emit,
  });

  assert.deepEqual(state.deliveries, []);
  db.close();
});
