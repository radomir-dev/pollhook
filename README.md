# pollhook

[![npm](https://img.shields.io/npm/v/pollhook)](https://www.npmjs.com/package/pollhook)
[![ci](https://github.com/radomir-dev/pollhook/actions/workflows/ci.yml/badge.svg)](https://github.com/radomir-dev/pollhook/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/pollhook)](LICENSE)

GitHub webhook deliveries without webhooks, for repositories where you cannot
create one.

`gh webhook forward` registers a webhook and streams its deliveries to your
machine. That is the right tool when you administer the repository. When you can
only read or write it — a contributor on someone else's project, a contractor
inside a customer's organisation, a CI job whose token only needs `pull` — there
is no webhook to register. pollhook takes the same flags, polls the REST API with
a read-only token, and prints the same GitHub-shaped payloads, so a handler
written for `gh webhook forward` keeps working against either.

    pollhook -E workflow_run,pull_request -R owner/name

![pollhook forwarding workflow_run and pull_request payloads without a webhook](https://raw.githubusercontent.com/radomir-dev/pollhook/main/docs/demo.gif)

Website: <https://radomir.dev/pollhook/>

## Same flags, same payloads

| `gh webhook forward` | pollhook | notes                                                       |
| -------------------- | -------- | ----------------------------------------------------------- |
| `-E`, `--events`     | same     | comma-separated names, or `*` for everything                |
| `-R`, `--repo`       | same     | one `owner/name`                                            |
| `-O`, `--org`        | same     | organisation events instead of a repository                 |
| `-U`, `--url`        | same     | POST instead of stdout; pollhook accepts a loopback address |
| `-S`, `--secret`     | same     | `X-Hub-Signature-256` on every POST                         |
| `-H`, `--github-host` | same     | GitHub Enterprise Server; untested                          |
| `--interval N`       | only     | seconds between polls, default 10, floor 5                  |

The output matches too: one JSON payload per line on stdout and
`[LOG] received event "..."` on stderr. With `-U`, each POST carries
`X-GitHub-Event`, `X-GitHub-Delivery`, the installation target headers and, with
`-S`, a real `X-Hub-Signature-256`.

## Who it is for

You can read a repository but not administer it, so a webhook is not an option:
a contributor on someone else's project, a contractor inside a customer's
organisation, a job whose token only has `pull`. You still need to hear about CI,
reviews or releases.

"Almost real time" is the honest phrase. A webhook pushes; pollhook polls. With
the default ten-second interval an event arrives within roughly ten seconds, not
instantly, and the event's own floor still applies. Where you can create a
webhook, use one: it delivers every transition. pollhook is for everywhere else.

## Table of contents

<!-- toc:start -->

1. [Same flags, same payloads](#same-flags-same-payloads)
1. [Who it is for](#who-it-is-for)
1. [Install](#install)
1. [Quick start](#quick-start)
1. [What you can do with it](#what-you-can-do-with-it)
1. [Configuration](#configuration)
1. [The daemon (optional)](#the-daemon-optional)
1. [Rate limits](#rate-limits)
1. [Reading status](#reading-status)
1. [CLI reference](#cli-reference)
1. [Limits](#limits)
1. [How it compares](#how-it-compares)
1. [Requirements](#requirements)
1. [Contributing](#contributing)
1. [License](#license)

<!-- toc:end -->

## Install

    npm install -g pollhook

or run it without installing: `npx pollhook --help`. Needs Node.js 22.13 or newer
([requirements](#requirements)).

## Quick start

1. Authenticate. pollhook uses `POLLHOOK_TOKEN`, then your `gh auth login`, then
   `GH_TOKEN` or `GITHUB_TOKEN`. A token that can read the repository is enough;
   Projects v2 events also need the `project` scope, package events `read:packages`.
2. Forward events with the same flags as `gh webhook forward`; the forward command
   needs no config file:

        pollhook -E workflow_run,pull_request -R owner/name

   Add `-E '*'` for every supported event, or `-O owner` for an organisation's
   events. Payloads go to stdout; `[LOG]` lines go to stderr.
3. Or POST them to a local handler, signed:

        pollhook -E pull_request -R owner/name \
          -U http://127.0.0.1:8787/hook -S "$WEBHOOK_SECRET"

   The URL must be loopback; pollhook does not listen on a port.
4. Create the config the wait commands and the daemon read:

        pollhook daemon init --repo owner/name --events workflow_run,pull_request

   It writes `~/.config/pollhook/config.json` and refuses to overwrite one without
   `--force`; `pollhook config add-repo` and `remove-repo` edit it later.

5. Wait for one thing without a stream:

        pollhook run 123456789                  # exits 0 on success, 1 on failure
        pollhook checks 42                      # every check on a pull request
        pollhook pr 42 --until merged

6. For a long-running stream, the optional daemon polls in the background:

        pollhook daemon start
        pollhook emit --brief

The first poll of each event only records current state, so you never get a replay
of history. A wait on something that already finished returns immediately.

Exit codes for the wait commands: `0` success, `1` the thing failed, `8` timeout,
`2` bad arguments.

## What you can do with it

1. **Forward events like `gh webhook forward`.** Same flags, same stdout/stderr
   shape, same GitHub payloads and headers — just polled, so no admin rights, no
   public URL and no hook left behind in the repository settings.
2. **Feed a local webhook handler.** `-U http://127.0.0.1:8787/hook` POSTs
   GitHub-shaped requests with `X-GitHub-Event`, `X-GitHub-Delivery` and, with
   `-S`, a real `X-Hub-Signature-256`. The same sink can be configured for the
   daemon under `deliver`, with `deliver.repos` and `deliver.events` narrowing what
   reaches it.
3. **Wait in scripts and agents.** `pollhook run`, `checks`, `pr`, `pages` and
   `wait --event ... --match key=value` block and exit with a meaningful code.
   Each one polls in its own process; no daemon is required.
4. **Run a background stream when you want one.** One daemon polls each configured
   target once and fans the deliveries out. `pollhook emit` prints one JSON delivery
   per line; `--brief` prints one readable line per delivery. A config edit does not
   drop the stream, and if the daemon restarts, `emit` reconnects with backoff and
   replays what it missed from the local store, printing each delivery once.

## Configuration

`~/.config/pollhook/config.json` (override with `--config` or `POLLHOOK_CONFIG`).
The daemon reloads it when the file changes or on `SIGHUP`; a broken edit is
reported as `configError` in `pollhook daemon status` and the old config keeps running.

    {
      "$schema": "https://unpkg.com/pollhook/pollhook.schema.json",
      "intervals": { "workflow_run": 10, "pull_request": 15 },
      "strategies": { "workflow_run": "while-active" },
      "repos": [
        {
          "repo": "owner/name",
          "events": ["workflow_run", "pull_request", "check_run", "status"],
          "intervalSeconds": 60,
          "intervals": { "check_run": 120, "status": 120 }
        }
      ],
      "orgs": [{ "org": "my-org", "events": ["team", "membership"], "intervalSeconds": 300 }],
      "deliver": { "url": "http://127.0.0.1:7345/hook", "secret": "change-me" },
      "stateDir": "~/.local/state/pollhook"
    }

1. **`repos[].events`** lists what to poll. Leave it out and every supported event is
   polled, which costs more requests; list only what you need. `pollhook events`
   shows every event with its minimum interval, and [docs/events.md](docs/events.md)
   documents what each one can and cannot report.
2. **Intervals** resolve per event: the repository's `intervals`, then the global
   `intervals`, then the target's `intervalSeconds` (default 60 for repositories,
   300 for organisations). The adapter's own floor always wins, and no interval
   can be under 5 seconds.
3. **`strategies`** picks `fixed` (default) or `while-active`. With `while-active`
   on `workflow_run`, polling relaxes to 30 seconds while every running workflow is
   still under half of its typical duration.
4. **`orgs`** covers organisation-level events (`team`, `membership`, `package`,
   `registry_package`). `packageTypes` narrows the package registries polled; the
   default is all six, and the narrowing applies to both package events.
5. **`deliver`** POSTs every matching delivery to a loopback `url`, retries with
   backoff, and keeps the filter in `repos` and `events` (both optional, both
   exact). A sink that keeps failing shows up in `pollhook daemon status` as
   `sink <url> failures=N last_error=...` instead of vanishing into the log. The
   control socket is a unix socket under `$XDG_RUNTIME_DIR`, named after the state
   directory, so pollhook opens no network port.
6. **`$schema`** points editors at [pollhook.schema.json](pollhook.schema.json), which
   autocompletes event names and flags typos while you type. `pollhook daemon init` adds it
   for you, and `pollhook config check` warns about keys pollhook ignores.

## The daemon (optional)

The forward command is a single process and needs no config. The wait commands read
the config but not the daemon.
The daemon is for the other mode: one background poller that serves `emit`,
`deliveries`, `poke` and `status` over a unix socket, and reloads its config when
the file changes. Nothing starts it for you.

1. `pollhook daemon start` runs it in the background, with its log in
   `~/.local/state/pollhook/daemon.log`; `pollhook daemon run` keeps it in the
   foreground, for systemd, containers and a hold on `Ctrl-C`. `pollhook daemon stop`
   stops it, `pollhook daemon status` reports on it.
2. A daemon started with `daemon start` exits after 30 minutes with no connected
   client, so a forgotten one does not spend your rate limit. One run by hand never
   exits, and neither does any daemon whose config has a `deliver.url`, since a
   webhook feed has to stay up.
3. The wait commands do not need it: each polls for itself, in its own process, over
   the same state store. Only `emit`, `deliveries`, `poke` and `daemon status` need
   the daemon, and they say so when it is not running.
4. Only one daemon runs per state directory. A second one refuses to start, even
   when its socket path differs.
5. `emit` reconnects when the daemon goes away, but never restarts it.

### Run it as a service

With systemd, copy [contrib/pollhook.service](contrib/pollhook.service) to
`~/.config/systemd/user/`, make sure `ExecStart` points at your `pollhook`
(`which pollhook`), then:

    systemctl --user daemon-reload
    systemctl --user enable --now pollhook
    journalctl --user -u pollhook -f

The unit keeps your home read-only except `~/.local/state`.

### Keep the checkout current

`contrib/autopull-pollhook.timer` runs `scripts/autopull.mjs` every two minutes: it fast-forwards `main`, reinstalls and rebuilds when `package.json` or the lockfile changed, then try-restarts the units named in `autopull.json`. A checkout with uncommitted changes is left alone, so local edits win.

## Rate limits

GitHub caps each token at a number of API requests per hour (5,000 for a normal
token). That is a rate limit, not a charge: reading the API costs nothing, and
pollhook is free to run. A `304 Not Modified` does not count against the limit, and
pollhook sends `If-None-Match` on every poll, so a quiet repository uses little of
it: a ten-minute run on one repository made 485 requests, 135 of them with bodies,
which is about 800 requests an hour counted against the limit. Every poll is delayed
by up to 10% at random, so targets that share an interval do not hit the API in
lockstep. When the remaining quota runs low the daemon stretches every interval (3x
under 15% remaining, 10x under 5%) and honours `Retry-After`. `pollhook poke` polls
immediately when you know something just happened.

## Reading status

`pollhook daemon status` prints one line per target:

    owner/repo  events=3  last_poll=...  next_poll=...  last_event=...
    quota 4869/5000 remaining, resets ...
    deliveries 60, waiters 0, streams 1, pid 1234

`error=` is a transient failure that clears after a clean round. `degraded=` lists
adapters GitHub answered with 403 or 404 (a feature that is disabled, or a token
without access); they retry hourly. `status --json` has the reasons.

## CLI reference

<!-- cli:start -->

| Command | What it does |
| --- | --- |
| `pollhook -E <events> -R <owner/name>\|-O <org> [-U <url>] [-S <secret>] [-H <host>] [--interval N]` | Streams webhook payloads to stdout, or POSTs them to -U, with the same flags as `gh webhook forward`. |
| `pollhook daemon init [--repo OWNER/NAME]... [--events a,b] [--force] [--config PATH]` | Writes a starter config and refuses to overwrite one. |
| `pollhook config check [--config PATH]` | Validates the config and prints the resolved interval and strategy per event. |
| `pollhook config add-repo OWNER/NAME [--events a,b] [--interval N] [--config PATH]` | Adds a repository to the config; a running daemon reloads it. |
| `pollhook config remove-repo OWNER/NAME [--config PATH]` | Removes a repository from the config. |
| `pollhook daemon start [--config PATH]` | Starts the poller in the background; every stream and waiter needs it. |
| `pollhook daemon stop` | Stops the running daemon. |
| `pollhook daemon status [--json]` | Shows last and next poll per target, quota, degraded adapters and waiters. |
| `pollhook daemon run [--config PATH] [--idle-exit 30m]` | Runs the daemon in the foreground, for systemd and containers. |
| `pollhook events` | Lists every implemented event with its polling floor. |
| `pollhook deliveries [--limit N] [--repo OWNER/NAME]` | Prints recent deliveries from the state store. |
| `pollhook emit [--brief]` | Streams deliveries from the daemon as JSON lines until stopped, reconnecting and replaying after a restart. |
| `pollhook run <run-id> [--repo OWNER/NAME] [--timeout 30m]` | Waits for a workflow run and exits with its conclusion. |
| `pollhook checks <pr> [--repo OWNER/NAME] [--timeout 30m]` | Waits for every check on a pull request's head commit. |
| `pollhook pr <pr> --until merged\|closed\|reviewed\|conflict [--repo OWNER/NAME] [--timeout 30m]` | Waits for a pull request to reach a state. |
| `pollhook pages <sha> [--repo OWNER/NAME] [--timeout 30m]` | Waits for the Pages build of a commit. |
| `pollhook wait --event EVENT [--match key=value]... [--repo OWNER/NAME] [--timeout 30m]` | Waits for any delivery matching an event and optional field matches. |
| `pollhook poke [--repo OWNER/NAME]` | Polls now instead of waiting out the interval. |
| `pollhook cleanup` | Reports that pollhook creates no webhooks. |

Flags:

- `pollhook -E <events> -R <owner/name>|-O <org> [-U <url>] [-S <secret>] [-H <host>] [--interval N]`: `-E, --events a,b` required; * polls every supported event; `-R, --repo OWNER/NAME` one repository, like gh webhook forward; `-O, --org NAME` organisation events instead of a repository; `-U, --url URL` loopback receiver; omitted means stdout; `-S, --secret VALUE` signs each POST with X-Hub-Signature-256; `-H, --github-host HOST` GitHub Enterprise Server, untested; `--interval N` poll interval in seconds, default 10
- `pollhook daemon init [--repo OWNER/NAME]... [--events a,b] [--force] [--config PATH]`: `--repo OWNER/NAME` repeatable, default a placeholder to edit; `--events a,b` comma-separated event names, default workflow_run,pull_request; `--force` overwrite an existing file; `--config PATH` config file, default ~/.config/pollhook/config.json
- `pollhook config check [--config PATH]`: `--config PATH` config file, default ~/.config/pollhook/config.json
- `pollhook config add-repo OWNER/NAME [--events a,b] [--interval N] [--config PATH]`: `--events a,b` comma-separated event names, default workflow_run,pull_request; `--interval N` poll interval in seconds; `--config PATH` config file, default ~/.config/pollhook/config.json
- `pollhook config remove-repo OWNER/NAME [--config PATH]`: `--config PATH` config file, default ~/.config/pollhook/config.json
- `pollhook daemon start [--config PATH]`: `--config PATH` config file, default ~/.config/pollhook/config.json
- `pollhook daemon status [--json]`: `--json` prints the raw status body
- `pollhook daemon run [--config PATH] [--idle-exit 30m]`: `--config PATH` config file, default ~/.config/pollhook/config.json
- `pollhook deliveries [--limit N] [--repo OWNER/NAME]`: `--limit N` how many to print, default 20; `--repo OWNER/NAME` targets one repository
- `pollhook emit [--brief]`: `--brief` one human line per delivery instead of the payload
- `pollhook run <run-id> [--repo OWNER/NAME] [--timeout 30m]`: `--repo OWNER/NAME` targets one repository; `--timeout 30m` how long to wait
- `pollhook checks <pr> [--repo OWNER/NAME] [--timeout 30m]`: `--repo OWNER/NAME` targets one repository; `--timeout 30m` how long to wait
- `pollhook pr <pr> --until merged|closed|reviewed|conflict [--repo OWNER/NAME] [--timeout 30m]`: `--until STATE` merged, closed, reviewed or conflict; `--repo OWNER/NAME` targets one repository; `--timeout 30m` how long to wait
- `pollhook pages <sha> [--repo OWNER/NAME] [--timeout 30m]`: `--repo OWNER/NAME` targets one repository; `--timeout 30m` how long to wait
- `pollhook wait --event EVENT [--match key=value]... [--repo OWNER/NAME] [--timeout 30m]`: `--event EVENT` event name, see `pollhook events`; `--match key=value` repeatable top-level field match; `--repo OWNER/NAME` targets one repository; `--timeout 30m` how long to wait
- `pollhook poke [--repo OWNER/NAME]`: `--repo OWNER/NAME` targets one repository

Exit codes: `0` success, `1` the waited-on run, check set or pull request failed, `8` timeout, `2` bad input or daemon unreachable.

<!-- cli:end -->

## Limits

Polling sees state, and a webhook is a history of transitions, so some things are
permanently different:

1. Transitions that leave no state behind are invisible: an object created and
   deleted between two polls, or a review submitted and dismissed before the next
   poll.
2. Short-lived states can be coalesced. A run may go from `queued` to `completed`
   as a single delivery.
3. `sender` is the authenticated user, not necessarily whoever acted.
4. GitHub App events (`installation*`, `marketplace_purchase`) are out of scope on
   purpose: they need an App, and pollhook works with a plain token. GraphQL-only
   state (review thread resolution, project status updates) is not supported yet.

pollhook is also deliberately not a webhook tool. It never creates a webhook or
an App, and it does not wrap `gh webhook forward`, which needs a real webhook and
admin rights; the point is webhooks without webhooks. It is read-only: it never sends `POST`, `PUT`, `PATCH` or `DELETE` to GitHub,
and nothing listens on a network interface. Deliveries are at-least-once and
de-duplicated by fingerprint.

## How it compares

1. `gh webhook forward` and smee.io relay real events, but need a webhook and admin
   rights, and the webhook stays behind in the repository settings. pollhook takes
   the same flags and payloads for people who cannot create one, at the cost of
   polling latency.
2. GitHub App delivery polling needs an App installed on the repository.
3. `gh event listen` is a waitlisted preview.
4. The Events API (`/repos/{owner}/{repo}/events`) has no CI, check or deployment
   events, and GitHub documents its latency as "anywhere from 30s to 6h".

## Requirements

1. **Node.js 22.13 or newer.** The state store uses the built-in `node:sqlite`,
   which is available without a flag from 22.13. pollhook has no native
   dependencies to compile.
2. **A GitHub token** that can read the repositories you watch, from
   `POLLHOOK_TOKEN`, `gh auth login`, or `GH_TOKEN`/`GITHUB_TOKEN`.
3. **GitHub.com.** For a GitHub Enterprise Server host, `POLLHOOK_API_URL` overrides
   the API base URL; that path is untested.
4. **Linux or macOS.** Developed and tested on Linux; the control socket is a unix
   socket, so Windows is not supported yet.

On Node 22.13 specifically, Node itself prints `ExperimentalWarning: SQLite is an
experimental feature` once at startup. It is harmless, and pollhook hides it on
later Node versions.

## Contributing

    git clone https://github.com/radomir-dev/pollhook && cd pollhook
    npm ci
    npm run doctor

`doctor` runs types, lint, format, architecture rules, dead-code detection, an
audit, the tests (vitest) with coverage floors, the generated-docs check, and the
build with a package check. CI runs the same command.

Mutation testing is separate because it takes a long time: `npm run mutation` runs
Stryker over `src/` with the suite, and a weekly workflow uploads the HTML report.
Stryker cannot read TypeScript 7's compiler API, so `stryker.config.json` points
`tsconfigFile` at a file that does not exist to skip its tsconfig rewrite. Pull request titles must follow
Conventional Commits; releases, the changelog and the npm publish are automated
from them. Open work is in the [issue tracker](https://github.com/radomir-dev/pollhook/issues).

## License

[MIT](LICENSE)
