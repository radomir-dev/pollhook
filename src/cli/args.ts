const VALUE_FLAGS = new Set([
  "--config",
  "--repo",
  "--timeout",
  "--until",
  "--limit",
  "--event",
  "--match",
  "--events",
  "--interval",
  "--idle-exit",
]);

export function valueFlag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

export function values(args: string[], name: string): string[] {
  const result: string[] = [];
  for (let index = 0; index < args.length; index++) {
    if (args[index] === name && args[index + 1] !== undefined) result.push(args[index + 1]!);
  }
  return result;
}

export function positionals(args: string[]): string[] {
  const result: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (VALUE_FLAGS.has(arg)) {
      index += 1;
      continue;
    }
    if (arg.startsWith("--")) continue;
    result.push(arg);
  }
  return result;
}

const MAX_DURATION_MS = 24 * 60 * 60 * 1000;

export function parseDuration(value: string | undefined, fallbackMs: number): number {
  if (!value) return fallbackMs;
  const match = /^(\d+)(s|m|h)?$/.exec(value);
  if (!match) throw new Error(`invalid duration ${value}`);
  const amount = Number(match[1]);
  const unit = match[2] ?? "s";
  const ms = unit === "h" ? amount * 3_600_000 : unit === "m" ? amount * 60_000 : amount * 1000;
  if (ms <= 0 || ms > MAX_DURATION_MS) {
    throw new Error(`invalid duration ${value}: it must be between 1s and 24h`);
  }
  return ms;
}

export function positiveInteger(value: string, name: string): number {
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0)
    throw new Error(`${name} must be a positive integer`);
  return number;
}

export function required<T>(value: T | undefined, name: string): T {
  if (value === undefined || value === "") throw new Error(`missing ${name}`);
  return value;
}
