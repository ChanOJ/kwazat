/**
 * Claude calls through the local Claude Code CLI (`claude -p`) instead of the API: for local
 * research runs by a developer signed in to Claude Code with a subscription, billed to that
 * subscription (`--llm-backend claude-cli`).
 * Never used by the worker in staging or production, which keeps the API key.
 *
 * The call is isolated from the developer's own Claude Code setup: an empty working directory
 * (no project CLAUDE.md), safe mode, no settings files (no output style), no tools, no MCP
 * servers, no skills, our own system prompt, nothing saved. The child gets a minimal environment:
 * no ANTHROPIC_API_KEY (the CLI would bill it) and nothing from a calling agent session.
 */
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emptyUsage, type Effort, type Usage } from "./claude.ts";

export type CliRequest = {
  model: string;
  effort: Effort;
  system: string;
  user: string;
  /** JSON Schema of a structured answer, validated by the CLI (see `structured`). */
  schema?: Record<string, unknown>;
};
/** `numTurns` above 1 means the CLI asked the model again (e.g. a `--json-schema` answer it rejected). */
export type CliResult = { text: string; usage: Usage; model: string; structured?: unknown; numTurns?: number };

/** Runs the CLI with arguments and stdin, returns its stdout. Replaced in tests. */
export type CliRunner = (args: string[], stdin: string, options: { cwd: string; env: Record<string, string> }) => Promise<string>;

const CLI_TIMEOUT_MS = 10 * 60_000;

export function cliArgs(req: CliRequest): string[] {
  return [
    "-p",
    "--model", req.model,
    "--effort", req.effort,
    "--system-prompt", req.system,
    "--output-format", "json",
    "--tools", "",
    // No CLAUDE.md, skills, plugins, hooks or output style of the developer's own setup.
    "--safe-mode",
    "--setting-sources=",
    "--settings", JSON.stringify({ outputStyle: "default" }),
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--no-session-persistence",
    ...(req.schema ? ["--json-schema", JSON.stringify(req.schema)] : []),
  ];
}

/** Variables the CLI needs to find itself and the subscription login (keychain under HOME). */
const CLI_ENV_KEYS = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TMPDIR"];

/**
 * The child's environment: an allowlist, so no API credentials reach it (the CLI uses the
 * subscription login) and no variable of a calling agent session changes its behaviour.
 */
export function cliEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return Object.fromEntries(CLI_ENV_KEYS.flatMap((k) => (env[k] === undefined ? [] : [[k, env[k]]])));
}

const spawnRunner: CliRunner = (args, stdin, { cwd, env }) =>
  new Promise((resolve, reject) => {
    const bin = process.env.KWAZAT_CLAUDE_BIN || "claude";
    const child = spawn(bin, args, { cwd, env: env as NodeJS.ProcessEnv, stdio: ["pipe", "pipe", "pipe"], timeout: CLI_TIMEOUT_MS });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => reject(new Error(`Cannot run "${bin}": ${e.message}`)));
    child.on("close", (code) => {
      // With --output-format json, errors (login, quota) still come as a JSON result on stdout.
      if (out.trim()) resolve(out);
      else reject(new Error(`"${bin}" exited with code ${code}: ${err.trim().slice(0, 500)}`));
    });
    child.stdin.end(stdin);
  });

type CliJson = {
  result?: string;
  is_error?: boolean;
  usage?: { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number };
  modelUsage?: Record<string, unknown>;
  structured_output?: unknown;
  num_turns?: number;
};

/** Parses the CLI's JSON result. Cost is 0: the subscription pays, not the API account. */
export function parseCliOutput(stdout: string, requestedModel: string): CliResult {
  let data: CliJson;
  try {
    data = JSON.parse(stdout) as CliJson;
  } catch {
    throw new Error(`Unexpected output from claude -p: ${stdout.slice(0, 300)}`);
  }
  if (data.is_error || typeof data.result !== "string") {
    throw new Error(`claude -p failed: ${data.result ?? "no result"}`);
  }
  const u = data.usage ?? {};
  const usage: Usage = {
    ...emptyUsage(),
    inputTokens: u.input_tokens ?? 0,
    outputTokens: u.output_tokens ?? 0,
    cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
    cacheReadTokens: u.cache_read_input_tokens ?? 0,
  };
  const model = Object.keys(data.modelUsage ?? {})[0] ?? requestedModel;
  return { text: data.result.trim(), usage, model, structured: data.structured_output, numTurns: data.num_turns };
}

export async function callClaudeCli(req: CliRequest, run: CliRunner = spawnRunner): Promise<CliResult> {
  const cwd = await mkdtemp(join(tmpdir(), "kwazat-claude-"));
  try {
    const result = parseCliOutput(await run(cliArgs(req), req.user, { cwd, env: cliEnv() }), req.model);
    if (req.schema && result.structured === undefined) {
      // Older CLIs put the JSON in the text result only.
      try {
        result.structured = JSON.parse(result.text);
      } catch {
        throw new Error(`claude -p returned no structured output: ${result.text.slice(0, 200)}`);
      }
    }
    return result;
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
