import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "vitest";
import { postDelivery } from "../src/delivery.ts";
import type { Delivery } from "../src/types.ts";

const delivery: Delivery = {
  id: "11111111-1111-1111-1111-111111111111",
  repo: "acme/app",
  event: "workflow_run",
  action: "completed",
  key: "7",
  payload: { action: "completed" },
  createdAt: new Date().toISOString(),
  deliveredAt: null,
};

async function serve(
  statuses: number[],
  run: (url: string, hits: () => number) => Promise<void>,
): Promise<void> {
  let hits = 0;
  const server = createServer((_request, response) => {
    const status = statuses[Math.min(hits, statuses.length - 1)]!;
    hits += 1;
    response.writeHead(status).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    await run(`http://127.0.0.1:${port}/hook`, () => hits);
  } finally {
    server.close();
  }
}

test("a failing target is retried with backoff until it accepts", async () => {
  await serve([500, 500, 204], async (url, hits) => {
    await postDelivery(delivery, { url });
    assert.equal(hits(), 3);
  });
});

test("a rejected delivery is not retried", async () => {
  await serve([400], async (url, hits) => {
    await assert.rejects(postDelivery(delivery, { url }), /delivery rejected with 400/);
    assert.equal(hits(), 1);
  });
});

test("a target that never recovers gives up after five attempts", async () => {
  await serve([503], async (url, hits) => {
    await assert.rejects(postDelivery(delivery, { url }), /delivery failed with 503/);
    assert.equal(hits(), 5);
  });
});

test("a redirect is rejected instead of followed", async () => {
  let stolen = 0;
  const other = createServer((_request, response) => {
    stolen += 1;
    response.writeHead(204).end();
  });
  await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
  const otherPort = (other.address() as AddressInfo).port;
  const redirecting = createServer((_request, response) => {
    response.writeHead(302, { location: `http://127.0.0.1:${otherPort}/stolen` }).end();
  });
  await new Promise<void>((resolve) => redirecting.listen(0, "127.0.0.1", resolve));
  const port = (redirecting.address() as AddressInfo).port;
  try {
    await assert.rejects(
      postDelivery(delivery, { url: `http://127.0.0.1:${port}/hook` }),
      /redirected with 302/,
    );
    assert.equal(stolen, 0, "the redirect target is never contacted");
  } finally {
    redirecting.close();
    other.close();
  }
});

test("a signed delivery carries a verifiable HMAC over the body", async () => {
  let signature = "";
  let body = "";
  const server = createServer((request, response) => {
    signature = String(request.headers["x-hub-signature-256"]);
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => (body += chunk));
    request.on("end", () => response.writeHead(204).end());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    await postDelivery(delivery, { url: `http://127.0.0.1:${port}/hook`, secret: "s3cret" });
    const expected = createHmac("sha256", "s3cret").update(body).digest("hex");
    assert.equal(signature, `sha256=${expected}`);
  } finally {
    server.close();
  }
});
