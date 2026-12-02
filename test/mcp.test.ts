import assert from "node:assert/strict";
import { test } from "vitest";
import type { Config } from "../src/config.ts";
import { startDaemon } from "../src/daemon.ts";
import { serveMcp } from "../src/mcp/server.ts";
import { PassThrough } from "node:stream";
import { FakeGitHub, tempStateDir } from "./helpers.ts";

function harness(stateDir: string): {
  raw(line: string): Promise<any>;
  send(line: unknown): Promise<any>;
  close(): Promise<void>;
} {
  const input = new PassThrough();
  const output = new PassThrough();
  const responses: any[] = [];
  let buffer = "";
  output.setEncoding("utf8");
  output.on("data", (chunk: string) => {
    buffer += chunk;
    for (let index = buffer.indexOf("\n"); index >= 0; index = buffer.indexOf("\n")) {
      responses.push(JSON.parse(buffer.slice(0, index)));
      buffer = buffer.slice(index + 1);
    }
  });
  const config = { repos: [], orgs: [], stateDir } as Config;
  void serveMcp(config, input, output);
  return {
    async raw(line: string) {
      return drain(line);
    },
    async send(line: unknown) {
      return drain(JSON.stringify(line));
    },
    async close() {
      input.end();
    },
  };

  async function drain(line: string): Promise<any> {
    const before = responses.length;
    input.write(`${line}\n`);
    const deadline = Date.now() + 3000;
    while (responses.length === before) {
      if (Date.now() > deadline) throw new Error("no response");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return responses[before];
  }
}

test("mcp initialises, echoes a supported protocol version and lists its tools", async () => {
  const mcp = harness(tempStateDir());
  try {
    const init = await mcp.send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {} },
    });
    assert.equal(init.result.protocolVersion, "2025-06-18");
    assert.equal(init.result.serverInfo.name, "pollhook");
    assert.deepEqual(init.result.capabilities, { tools: {} });

    const unknown = await mcp.send({
      jsonrpc: "2.0",
      id: 2,
      method: "initialize",
      params: { protocolVersion: "1999-01-01" },
    });
    assert.equal(unknown.result.protocolVersion, "2025-06-18", "an unknown version falls forward");

    const list = await mcp.send({ jsonrpc: "2.0", id: 3, method: "tools/list" });
    assert.deepEqual(
      list.result.tools.map((tool: any) => tool.name),
      ["status", "deliveries", "wait"],
    );
  } finally {
    await mcp.close();
  }
});

test("mcp reports deliveries from the daemon and refuses an unknown method", async () => {
  const stateDir = tempStateDir();
  const previous = process.env.XDG_RUNTIME_DIR;
  process.env.XDG_RUNTIME_DIR = stateDir;
  const daemon = await startDaemon(
    {
      repos: [{ repo: "acme/app", events: ["workflow_run"], intervalMs: 60_000, checkRefLimit: 5 }],
      orgs: [],
      stateDir,
    },
    { gh: new FakeGitHub({}), watch: false },
  );
  const mcp = harness(stateDir);
  try {
    const listed = await mcp.send({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "deliveries", arguments: { limit: 5 } },
    });
    assert.deepEqual(JSON.parse(listed.result.content[0].text), []);

    const status = await mcp.send({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "status", arguments: {} },
    });
    assert.equal(JSON.parse(status.result.content[0].text).repos[0].repo, "acme/app");

    const missing = await mcp.send({ jsonrpc: "2.0", id: 3, method: "nope" });
    assert.equal(missing.error.code, -32601);
  } finally {
    await mcp.close();
    await daemon.close();
    if (previous === undefined) delete process.env.XDG_RUNTIME_DIR;
    else process.env.XDG_RUNTIME_DIR = previous;
  }
});

test("mcp answers a malformed line and keeps the stream usable", async () => {
  const mcp = harness(tempStateDir());
  try {
    const broken = await mcp.raw("{ not json");
    assert.equal(broken.error.code, -32700);

    const ping = await mcp.send({ jsonrpc: "2.0", id: 1, method: "ping" });
    assert.deepEqual(ping.result, {});
  } finally {
    await mcp.close();
  }
});
