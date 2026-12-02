export interface FlagSpec {
  flag: string;
  description: string;
}

export interface CommandSpec {
  name: string;
  args: string;
  summary: string;
  flags?: FlagSpec[];
}

export const EXIT_CODES: FlagSpec[] = [
  { flag: "0", description: "success" },
  { flag: "1", description: "the waited-on run, check set or pull request failed" },
  { flag: "8", description: "timeout" },
  { flag: "2", description: "bad input or daemon unreachable" },
];

const REPO: FlagSpec = { flag: "--repo OWNER/NAME", description: "targets one repository" };
const TIMEOUT: FlagSpec = { flag: "--timeout 30m", description: "how long to wait" };

const CONFIG: FlagSpec = {
  flag: "--config PATH",
  description: "config file, default ~/.config/pollhook/config.json",
};
const EVENTS: FlagSpec = {
  flag: "--events a,b",
  description: "comma-separated event names, default workflow_run,pull_request",
};

export const COMMANDS: CommandSpec[] = [
  {
    name: "",
    args: "-E <events> -R <owner/name>|-O <org> [-U <url>] [-S <secret>] [-H <host>] [--interval N]",
    summary:
      "Streams webhook payloads to stdout, or POSTs them to -U, with the same flags as `gh webhook forward`.",
    flags: [
      { flag: "-E, --events a,b", description: "required; * polls every supported event" },
      { flag: "-R, --repo OWNER/NAME", description: "one repository, like gh webhook forward" },
      { flag: "-O, --org NAME", description: "organisation events instead of a repository" },
      { flag: "-U, --url URL", description: "loopback receiver; omitted means stdout" },
      { flag: "-S, --secret VALUE", description: "signs each POST with X-Hub-Signature-256" },
      { flag: "-H, --github-host HOST", description: "GitHub Enterprise Server, untested" },
      { flag: "--interval N", description: "poll interval in seconds, default 10" },
    ],
  },
  {
    name: "daemon init",
    args: "[--repo OWNER/NAME]... [--events a,b] [--force] [--config PATH]",
    summary: "Writes a starter config and refuses to overwrite one.",
    flags: [
      { flag: "--repo OWNER/NAME", description: "repeatable, default a placeholder to edit" },
      EVENTS,
      { flag: "--force", description: "overwrite an existing file" },
      CONFIG,
    ],
  },
  {
    name: "config check",
    args: "[--config PATH]",
    summary: "Validates the config and prints the resolved interval and strategy per event.",
    flags: [CONFIG],
  },
  {
    name: "config add-repo",
    args: "OWNER/NAME [--events a,b] [--interval N] [--config PATH]",
    summary: "Adds a repository to the config; a running daemon reloads it.",
    flags: [EVENTS, { flag: "--interval N", description: "poll interval in seconds" }, CONFIG],
  },
  {
    name: "config remove-repo",
    args: "OWNER/NAME [--config PATH]",
    summary: "Removes a repository from the config.",
    flags: [CONFIG],
  },
  {
    name: "daemon start",
    args: "[--config PATH]",
    summary: "Starts the poller in the background; every stream and waiter needs it.",
    flags: [CONFIG],
  },
  { name: "daemon stop", args: "", summary: "Stops the running daemon." },
  {
    name: "daemon status",
    args: "[--json]",
    summary: "Shows last and next poll per target, quota, degraded adapters and waiters.",
    flags: [{ flag: "--json", description: "prints the raw status body" }],
  },
  {
    name: "daemon run",
    args: "[--config PATH] [--idle-exit 30m]",
    summary: "Runs the daemon in the foreground, for systemd and containers.",
    flags: [CONFIG],
  },
  { name: "events", args: "", summary: "Lists every implemented event with its polling floor." },
  {
    name: "mcp",
    args: "",
    summary:
      "Speaks MCP over stdio and answers status, deliveries and wait from the running daemon.",
  },
  {
    name: "deliveries",
    args: "[--limit N] [--repo OWNER/NAME]",
    summary: "Prints recent deliveries from the state store.",
    flags: [{ flag: "--limit N", description: "how many to print, default 20" }, REPO],
  },
  {
    name: "emit",
    args: "[--brief]",
    summary:
      "Streams deliveries from the daemon as JSON lines until stopped, reconnecting and replaying after a restart.",
    flags: [{ flag: "--brief", description: "one human line per delivery instead of the payload" }],
  },
  {
    name: "run",
    args: "<run-id> [--repo OWNER/NAME] [--timeout 30m]",
    summary: "Waits for a workflow run and exits with its conclusion.",
    flags: [REPO, TIMEOUT],
  },
  {
    name: "checks",
    args: "<pr> [--repo OWNER/NAME] [--timeout 30m]",
    summary: "Waits for every check on a pull request's head commit.",
    flags: [REPO, TIMEOUT],
  },
  {
    name: "pr",
    args: "<pr> --until merged|closed|reviewed|conflict [--repo OWNER/NAME] [--timeout 30m]",
    summary: "Waits for a pull request to reach a state.",
    flags: [
      { flag: "--until STATE", description: "merged, closed, reviewed or conflict" },
      REPO,
      TIMEOUT,
    ],
  },
  {
    name: "pages",
    args: "<sha> [--repo OWNER/NAME] [--timeout 30m]",
    summary: "Waits for the Pages build of a commit.",
    flags: [REPO, TIMEOUT],
  },
  {
    name: "wait",
    args: "--event EVENT [--match key=value]... [--repo OWNER/NAME] [--timeout 30m]",
    summary: "Waits for any delivery matching an event and optional field matches.",
    flags: [
      { flag: "--event EVENT", description: "event name, see `pollhook events`" },
      { flag: "--match key=value", description: "repeatable top-level field match" },
      REPO,
      TIMEOUT,
    ],
  },
  {
    name: "poke",
    args: "[--repo OWNER/NAME]",
    summary: "Polls now instead of waiting out the interval.",
    flags: [REPO],
  },
  { name: "cleanup", args: "", summary: "Reports that pollhook creates no webhooks." },
];

export function invocation(command: CommandSpec): string {
  return ["pollhook", command.name, command.args].filter(Boolean).join(" ");
}
