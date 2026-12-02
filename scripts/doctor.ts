import { execFile } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { Listr } from "listr2";

const run = promisify(execFile);
const root = join(import.meta.dirname, "..");

interface Result {
  stdout: string;
  stderr: string;
}

async function exec(command: string, ...args: string[]): Promise<Result> {
  try {
    const result = await run(command, args, {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    });
    return { stdout: result.stdout, stderr: result.stderr };
  } catch (error: any) {
    const detail = [error.stdout, error.stderr].filter(Boolean).join("\n").trim();
    throw new Error(detail || error.message);
  }
}

const failures: string[] = [];

const task = (title: string, body: () => Promise<string>) => ({
  title,
  task: async () => {
    try {
      return await body();
    } catch (error) {
      failures.push(title);
      throw error;
    }
  },
});

const tasks = new Listr(
  [
    task("Typecheck", async () => {
      await exec("npx", "tsc", "--noEmit");
      return "no type errors";
    }),
    task("Lint", async () => {
      await exec("npx", "oxlint", "src", "test", "scripts");
      return "no findings";
    }),
    task("Format", async () => {
      await exec("npx", "oxfmt", "--check", "src", "test", "scripts");
      return "formatting is current";
    }),
    task("Architecture", async () => {
      await exec(
        "npx",
        "depcruise",
        "src",
        "test",
        "scripts",
        "--config",
        ".dependency-cruiser.cjs",
      );
      return "no cycles and no layer violations";
    }),
    task("Dead code and unused dependencies", async () => {
      await exec("npx", "knip", "--no-progress");
      return "nothing unused";
    }),
    task("Dependency audit", async () => {
      await exec("npm", "audit", "--omit=dev", "--audit-level=high");
      return "no high or critical advisories in what ships";
    }),
    task("Tests and coverage", async () => {
      const { stdout } = await exec("npx", "vitest", "run", "--coverage");
      const tests = /Tests\s+(\d+) passed/.exec(stdout)?.[1];
      const lines = /Lines\s+:\s+([\d.]+)%/.exec(stdout)?.[1];
      return `${tests} tests pass; ${lines}% of lines covered, above the floors in vitest.config.ts`;
    }),
    task("Generated docs", async () => {
      await exec("node", "scripts/cli-docs.ts", "--check");
      return "README is current";
    }),
    task("Schema, docs and tests cover every event", async () => {
      const [{ IMPLEMENTED_EVENTS }, { configSchema }] = await Promise.all([
        import("../src/registry.ts"),
        import("../src/config/schema.ts"),
      ]);
      const committed = readFileSync(join(root, "pollhook.schema.json"), "utf8");
      if (committed !== `${JSON.stringify(configSchema(), null, 2)}\n`) {
        throw new Error("pollhook.schema.json is stale; regenerate it from configSchema()");
      }
      const docs = readFileSync(join(root, "docs/events.md"), "utf8");
      const tests = readdirSync(join(root, "test"))
        .filter((file) => file.endsWith(".test.ts"))
        .map((file) => readFileSync(join(root, "test", file), "utf8"))
        .join("\n");
      const adapters = readdirSync(join(root, "src/adapters")).filter(
        (file) => file.endsWith(".ts") && file !== "common.ts",
      );
      const missingDocs = IMPLEMENTED_EVENTS.filter((event) => !docs.includes(`\`${event}\``));
      const missingTests = adapters.filter((file) => {
        const base = file.slice(0, -3);
        return !tests.includes(`adapters/${base}.ts`) && !tests.includes(base.replaceAll("-", "_"));
      });
      if (missingDocs.length > 0) throw new Error(`undocumented: ${missingDocs.join(", ")}`);
      if (missingTests.length > 0) throw new Error(`untested adapters: ${missingTests.join(", ")}`);
      return `${IMPLEMENTED_EVENTS.length} events documented, ${adapters.length} adapters tested`;
    }),
    task("The example config parses", async () => {
      const { parseConfig } = await import("../src/config.ts");
      const raw = JSON.parse(readFileSync(join(root, "pollhook.example.json"), "utf8"));
      parseConfig(raw, "pollhook.example.json");
      if (!raw.$schema) throw new Error("pollhook.example.json has no $schema");
      return "pollhook.example.json is valid";
    }),
    task("No committed secrets", async () => {
      const { stdout } = await exec("git", "ls-files", "-z");
      const files = stdout.split("\0").filter(Boolean);
      const patterns: Array<[string, RegExp]> = [
        ["GitHub token", /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/],
        ["AWS access key", /\bAKIA[0-9A-Z]{16}\b/],
        ["private key", /-----BEGIN (?:RSA |OPENSSH |EC |DSA )?PRIVATE KEY-----/],
        ["OpenAI key", /\bsk-[A-Za-z0-9]{20,}\b/],
      ];
      const hits: string[] = [];
      for (const file of files) {
        if (!/\.(ts|js|json|md|ya?ml|txt|service|example|svg)$/.test(file)) continue;
        if (file.endsWith("package-lock.json")) continue;
        const text = readFileSync(join(root, file), "utf8");
        for (const [name, pattern] of patterns) {
          if (pattern.test(text)) hits.push(`${file} (${name})`);
        }
      }
      if (hits.length > 0) throw new Error(`possible secrets: ${hits.join(", ")}`);
      return `${files.length} tracked files scanned`;
    }),
    task("Build and package", async () => {
      await exec("npm", "run", "build");
      await exec("npx", "publint", "--strict");
      const help = await exec(process.execPath, "dist/cli.js", "--help");
      if (!help.stdout.includes("pollhook: GitHub webhook deliveries")) {
        throw new Error("the built CLI does not answer --help");
      }
      const events = await exec(process.execPath, "dist/cli.js", "events");
      const { IMPLEMENTED_EVENTS } = await import("../src/registry.ts");
      const listed = events.stdout.trim().split("\n").filter(Boolean).length;
      if (listed !== IMPLEMENTED_EVENTS.length) {
        throw new Error(
          `the built CLI lists ${listed} events, the registry has ${IMPLEMENTED_EVENTS.length}`,
        );
      }
      await exec(
        process.execPath,
        "dist/cli.js",
        "config",
        "check",
        "--config",
        "pollhook.example.json",
      );
      const { stdout } = await exec("npm", "pack", "--dry-run", "--json", "--ignore-scripts");
      const [report] = JSON.parse(stdout) as Array<{ files: Array<{ path: string }> }>;
      const packed = report!.files.map((file) => file.path);
      const missing = ["dist/cli.js", "pollhook.schema.json", "README.md", "LICENSE"].filter(
        (file) => !packed.includes(file),
      );
      const forbidden = packed.filter((file) =>
        /^(src|test|coverage|dist-site|\.slim)\//.test(file),
      );
      if (missing.length > 0) throw new Error(`package is missing ${missing.join(", ")}`);
      if (forbidden.length > 0) throw new Error(`package ships ${forbidden.join(", ")}`);
      return `builds, packs ${packed.length} files and runs`;
    }),
  ],
  { concurrent: true, exitOnError: false, rendererOptions: { showErrorMessage: true } },
);

await tasks.run();

if (failures.length > 0) {
  process.stderr.write(`\ndoctor: ${failures.length} check(s) failed: ${failures.join(", ")}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write("\ndoctor: all checks passed\n");
}
