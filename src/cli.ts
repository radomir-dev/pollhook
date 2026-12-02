#!/usr/bin/env node
import "./quiet.ts";
import { configPath, loadConfig } from "./config.ts";
import { positionals, valueFlag } from "./cli/args.ts";
import { initCommand, runConfigCommand } from "./cli/config-commands.ts";
import { dispatchCommand } from "./cli/commands.ts";
import { runDaemonCommand } from "./cli/daemon-commands.ts";
import { forwardRequest, isForwardInvocation, runForward } from "./cli/forward.ts";
import { brief } from "./cli/format.ts";
import { stream } from "./cli/rpc.ts";
import { serveMcp } from "./mcp/server.ts";
import { USAGE } from "./cli/usage.ts";
import { errorMessage } from "./util.ts";

async function main(argv: string[]): Promise<number> {
  const [command, ...args] = argv;
  if (!command || command === "--help" || command === "-h") {
    process.stdout.write(USAGE);
    return 0;
  }
  if (isForwardInvocation(argv)) return runForward(forwardRequest(argv));

  const handled = runConfigCommand(command, args);
  if (handled !== undefined) return handled;
  if (command === "daemon" && positionals(args)[0] === "init") return initCommand(args);

  const configFile = configPath(valueFlag(args, "--config"));
  process.env.POLLHOOK_CONFIG = configFile;
  const config = loadConfig(configFile);
  if (command === "daemon") return runDaemonCommand(config, args);
  if (command === "mcp") {
    await serveMcp(config);
    return 0;
  }
  if (command === "emit") {
    await stream(config, { op: "emit" }, args.includes("--brief") ? brief : undefined);
    return 0;
  }
  return dispatchCommand(config, command, args);
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    process.stderr.write(`pollhook: ${errorMessage(error)}\n`);
    process.exitCode = 2;
  },
);
