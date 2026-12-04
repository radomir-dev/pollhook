#!/usr/bin/env node
// Fast-forward this checkout to origin/<branch> and refresh whatever it serves.
// autopull.json says how to install, build and which user units to restart.
// A dirty tree is left alone on purpose: local edits win over the pull.
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const run = promisify(execFile);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULTS = { branch: "main", install: null, build: null, restart: [] };
const PACKAGE_FILE = /(^|\/)(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/;

const git = async (...args) => (await run("git", args, { cwd: ROOT })).stdout.trim();

const systemctl = async (...args) => {
  try {
    await run("systemctl", ["--user", ...args]);
  } catch (error) {
    console.log(`systemctl ${args.join(" ")}: ${String(error.stderr ?? error.message).trim()}`);
  }
};

const readConfig = async () => {
  try {
    return { ...DEFAULTS, ...JSON.parse(await readFile(join(ROOT, "autopull.json"), "utf8")) };
  } catch (error) {
    if (error.code === "ENOENT") return DEFAULTS;
    throw new Error(`autopull.json is not valid JSON: ${error.message}`);
  }
};

const sync = async () => {
  const config = await readConfig();
  const branch = await git("rev-parse", "--abbrev-ref", "HEAD");
  if (branch !== config.branch)
    return console.log(`on ${branch}, not ${config.branch}: nothing to pull`);

  await git("fetch", "--quiet", "origin", config.branch);
  const before = await git("rev-parse", "HEAD");
  const target = await git("rev-parse", `origin/${config.branch}`);
  if (before === target) return;

  if ((await git("status", "--porcelain", "--untracked-files=no")) !== "") {
    return console.log("local changes present, leaving the checkout alone");
  }

  await git("merge", "--ff-only", `origin/${config.branch}`);
  const changed = (await git("diff", "--name-only", before, target)).split("\n").filter(Boolean);

  if (config.install && changed.some((file) => PACKAGE_FILE.test(file))) {
    await run("sh", ["-c", config.install], { cwd: ROOT });
  }
  if (config.build) await run("sh", ["-c", config.build], { cwd: ROOT });

  for (const unit of config.restart) await systemctl("try-restart", unit);
  console.log(
    `pulled ${before.slice(0, 7)}..${target.slice(0, 7)} and restarted ${config.restart.length} unit(s)`,
  );
};

await sync().catch((error) => {
  console.error(String(error.stderr ?? error.message ?? error).trim());
  process.exitCode = 1;
});
