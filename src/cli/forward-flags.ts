const ALIASES: Record<string, string> = {
  "-E": "events",
  "--events": "events",
  "-R": "repo",
  "--repo": "repo",
  "-O": "org",
  "--org": "org",
  "-U": "url",
  "--url": "url",
  "-S": "secret",
  "--secret": "secret",
  "-H": "github-host",
  "--github-host": "github-host",
  "--interval": "interval",
};

export function parseFlags(argv: string[]): Map<string, string> {
  const flags = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!;
    const [flag, inline] = splitInline(token);
    const name = ALIASES[flag];
    if (!name) usageError(`unknown option ${token}`);
    const value = inline ?? argv[++index];
    if (value === undefined || value === "") usageError(`${flag} needs a value`);
    flags.set(name, value);
  }
  return flags;
}

function splitInline(token: string): [string, string | undefined] {
  const index = token.indexOf("=");
  if (!token.startsWith("--") || index < 0) return [token, undefined];
  return [token.slice(0, index), token.slice(index + 1)];
}

export function usageError(message: string): never {
  throw new Error(`${message}\n\npollhook -E <events> -R <owner/name> [-U <url>] [--help]`);
}
