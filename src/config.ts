import { readFileSync } from "node:fs";
import { implementedEvents } from "./registry.ts";
import {
  EVENTS_DOC_URL,
  MAX_INTERVAL_SECONDS,
  MIN_INTERVAL_SECONDS,
  missingConfigMessage,
} from "./config/help.ts";
import { parseTuning, type EventTuning } from "./config/tuning.ts";
import type { AdapterScope, EventName, PackageType } from "./types.ts";
import { PACKAGE_TYPES } from "./types.ts";
import { errorMessage, expandHome } from "./util.ts";

interface RepoConfig extends EventTuning {
  repo: string;
  events: EventName[];
  intervalMs: number;
  checkRefLimit: number;
}

interface OrgConfig extends EventTuning {
  org: string;
  events: EventName[];
  intervalMs: number;
  packageTypes: PackageType[];
}

export interface DeliverConfig {
  url: string;
  secret?: string;
  repos?: string[];
  events?: EventName[];
}

export interface Config extends EventTuning {
  repos: RepoConfig[];
  orgs: OrgConfig[];
  stateDir: string;
  deliver?: DeliverConfig;
}

const DEFAULT_CONFIG = "~/.config/pollhook/config.json";
const DEFAULT_STATE = "~/.local/state/pollhook";
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const ORG_PATTERN = /^[A-Za-z0-9_.-]+$/;

export function configPath(override?: string): string {
  return expandHome(override ?? process.env.POLLHOOK_CONFIG ?? DEFAULT_CONFIG);
}

export function loadConfig(override?: string): Config {
  const path = configPath(override);
  return parseConfig(readConfigFile(path), path);
}

function readConfigFile(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new Error(missingConfigMessage(path));
    throw new Error(`cannot read config ${path}: ${errorMessage(error)}`);
  }
}

export function parseConfig(raw: unknown, path: string): Config {
  if (!isRecord(raw)) throw new Error(`config ${path} must be a JSON object`);

  const reposRaw = raw.repos ?? [];
  const orgsRaw = raw.orgs ?? [];
  if (!Array.isArray(reposRaw)) throw new Error(`config ${path}: repos must be an array`);
  if (!Array.isArray(orgsRaw)) throw new Error(`config ${path}: orgs must be an array`);
  const repos = reposRaw.map((entry, index) => parseRepo(entry, index, path));
  const orgs = orgsRaw.map((entry, index) => parseOrg(entry, index, path));
  if (repos.length === 0 && orgs.length === 0) {
    throw new Error(`config ${path}: at least one of repos or orgs is required`);
  }
  rejectDuplicateTargets(repos, orgs, path);

  const stateDir = expandHome(typeof raw.stateDir === "string" ? raw.stateDir : DEFAULT_STATE);
  const deliver = raw.deliver === undefined ? undefined : parseDeliver(raw.deliver, path);
  const tuning = parseTuning(raw, path, "config", implementedEvents("repo"));
  return { repos, orgs, stateDir, ...tuning, ...(deliver ? { deliver } : {}) };
}

function rejectDuplicateTargets(repos: RepoConfig[], orgs: OrgConfig[], path: string): void {
  const seenRepos = new Set<string>();
  for (const repo of repos) {
    if (seenRepos.has(repo.repo))
      throw new Error(`config ${path}: repository ${repo.repo} is listed twice`);
    seenRepos.add(repo.repo);
  }
  const seenOrgs = new Set<string>();
  for (const org of orgs) {
    if (seenOrgs.has(org.org)) throw new Error(`config ${path}: org ${org.org} is listed twice`);
    seenOrgs.add(org.org);
  }
}

function parseRepo(value: unknown, index: number, path: string): RepoConfig {
  if (!isRecord(value)) throw new Error(`config ${path}: repos[${index}] must be an object`);
  const repo = value.repo;
  if (typeof repo !== "string" || !REPO_PATTERN.test(repo)) {
    throw new Error(`config ${path}: repos[${index}].repo must look like owner/name`);
  }
  const intervalSeconds = intervalFor(value.intervalSeconds, 60, path, `repos[${index}]`);
  const events = parseEvents(value.events, index, path, "repos", "repo");
  return {
    repo,
    events,
    intervalMs: intervalSeconds * 1000,
    checkRefLimit: positiveNumber(value.checkRefLimit, 5),
    ...parseTuning(value, path, `repos[${index}]`, events),
  };
}

function parseOrg(value: unknown, index: number, path: string): OrgConfig {
  if (!isRecord(value)) throw new Error(`config ${path}: orgs[${index}] must be an object`);
  const org = value.org;
  if (typeof org !== "string" || !ORG_PATTERN.test(org)) {
    throw new Error(`config ${path}: orgs[${index}].org must be an organization name`);
  }
  const intervalSeconds = intervalFor(value.intervalSeconds, 300, path, `orgs[${index}]`);
  const events = parseEvents(value.events, index, path, "orgs", "org");
  return {
    org,
    events,
    intervalMs: intervalSeconds * 1000,
    packageTypes: parsePackageTypes(value.packageTypes, index, path),
    ...parseTuning(value, path, `orgs[${index}]`, events),
  };
}

function parsePackageTypes(value: unknown, index: number, path: string): PackageType[] {
  if (value === undefined) return [...PACKAGE_TYPES];
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`config ${path}: orgs[${index}].packageTypes must be a non-empty array`);
  }
  for (const type of value) {
    if (!PACKAGE_TYPES.includes(type as PackageType)) {
      throw new Error(
        `config ${path}: orgs[${index}].packageTypes has "${type}"; supported: ${PACKAGE_TYPES.join(", ")}`,
      );
    }
  }
  return [...new Set(value as PackageType[])];
}

function parseEvents(
  value: unknown,
  index: number,
  path: string,
  group: string,
  scope: AdapterScope,
): EventName[] {
  const allowed = implementedEvents(scope);
  if (value === undefined) return [...allowed];
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`config ${path}: ${group}[${index}].events must be a non-empty array`);
  }
  for (const event of value) {
    if (!allowed.includes(event as EventName)) {
      throw new Error(
        `config ${path}: event "${event}" is not available for ${scope} targets; supported: ${allowed.join(", ") || "none"}\nwhat each event reports: ${EVENTS_DOC_URL}`,
      );
    }
  }
  return [...new Set(value as EventName[])];
}

function intervalFor(value: unknown, fallback: number, path: string, label: string): number {
  const seconds = positiveNumber(value, fallback);
  if (seconds < MIN_INTERVAL_SECONDS) {
    throw new Error(
      `config ${path}: ${label}.intervalSeconds must be at least ${MIN_INTERVAL_SECONDS}`,
    );
  }
  if (seconds > MAX_INTERVAL_SECONDS) {
    throw new Error(
      `config ${path}: ${label}.intervalSeconds must be at most ${MAX_INTERVAL_SECONDS}`,
    );
  }
  return seconds;
}

function parseDeliver(value: unknown, path: string): DeliverConfig {
  if (!isRecord(value) || typeof value.url !== "string") {
    throw new Error(`config ${path}: deliver.url is required`);
  }
  let url: URL;
  try {
    url = new URL(value.url);
  } catch {
    throw new Error(`config ${path}: deliver.url is not a valid URL`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`config ${path}: deliver.url must be http or https`);
  }
  if (!LOOPBACK.has(url.hostname)) {
    throw new Error(`config ${path}: deliver.url must be loopback, got ${url.hostname}`);
  }
  if (value.secret !== undefined && typeof value.secret !== "string") {
    throw new Error(`config ${path}: deliver.secret must be a string`);
  }
  return {
    url: value.url,
    ...(value.secret === undefined ? {} : { secret: value.secret }),
    ...(value.repos === undefined ? {} : { repos: deliverRepos(value.repos, path) }),
    ...(value.events === undefined ? {} : { events: deliverEvents(value.events, path) }),
  };
}

function deliverRepos(value: unknown, path: string): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`config ${path}: deliver.repos must be a non-empty array`);
  }
  for (const repo of value) {
    if (typeof repo !== "string" || !REPO_PATTERN.test(repo)) {
      throw new Error(`config ${path}: deliver.repos entries must look like owner/name`);
    }
  }
  return [...new Set(value as string[])];
}

function deliverEvents(value: unknown, path: string): EventName[] {
  const allowed = implementedEvents("repo").concat(implementedEvents("org"));
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`config ${path}: deliver.events must be a non-empty array`);
  }
  for (const event of value) {
    if (!allowed.includes(event as EventName)) {
      throw new Error(
        `config ${path}: event "${String(event)}" cannot be delivered; supported: ${allowed.join(", ")}`,
      );
    }
  }
  return [...new Set(value as EventName[])];
}

function positiveNumber(value: unknown, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`expected a positive number, got ${JSON.stringify(value)}`);
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
