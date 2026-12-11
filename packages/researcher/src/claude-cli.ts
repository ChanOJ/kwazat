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
/**
 * `numTurns`: model turns. With a schema, 2 is normal (the StructuredOutput tool call, then a
 * short final turn); each extra turn is the CLI rejecting the answer and the model writing it
 * again. `rejections` holds what the CLI told the model each time (tool errors, reminders).
 */
export type CliResult = { text: string; usage: Usage; model: string; structured?: unknown; numTurns?: number; rejections: string[] };

/** Turns of a normal `--json-schema` call: the StructuredOutput tool call, then the final turn. */
export const SCHEMA_CALL_TURNS = 2;

/** Runs the CLI with arguments and stdin, returns its stdout. Replaced in tests. */
export type CliRunner = (args: string[], stdin: string, options: { cwd: string; env: Record<string, string> }) => Promise<string>;

const CLI_TIMEOUT_MS = 10 * 60_000;

export function cliArgs(req: CliRequest): string[] {
  return [
    "-p",
    "--model", req.model,
    "--effort", req.effort,
    "--system-prompt", req.system,
    // stream-json (which needs --verbose) rather than json: the final result is the same object,
    // and the messages before it show why the CLI re-asked the model (see `rejections`).
    "--output-format", "stream-json",
    "--verbose",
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
  return { ...Object.fromEntries(CLI_ENV_KEYS.flatMap((k) => (env[k] === undefined ? [] : [[k, env[k]]]))), ...CLI_SETTINGS };
}

/**
 * Fine-grained tool streaming off. With it (the CLI's default on the Anthropic API), the API
 * streams the StructuredOutput tool input without checking that it is valid JSON, and Haiku's
 * 20-25 KB extraction answers came back unparsable in about a third of the calls, each one
 * costing a full extra turn (Q329 benchmark, 2026-12-11, docs/research-cost.md).
 */
const CLI_SETTINGS = { CLAUDE_CODE_ENABLE_FINE_GRAINED_TOOL_STREAMING: "false" };

/** The default runner: spawns `claude` (or KWAZAT_CLAUDE_BIN). */
export const spawnRunner: CliRunner = (args, stdin, { cwd, env }) =>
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
  type?: string;
  result?: string;
  is_error?: boolean;
  usage?: { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number };
  modelUsage?: Record<string, unknown>;
  structured_output?: unknown;
  num_turns?: number;
  message?: { content?: unknown };
};

type ContentBlock = { type?: string; text?: string; content?: unknown; is_error?: boolean };

const REJECTION_MAX_CHARS = 600;

const blockText = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((b: ContentBlock) => (typeof b?.text === "string" ? b.text : "")).join(" ")
      : "";

/**
 * What the CLI sent back to the model during the call (stream-json `user` messages): tool
 * errors such as "Output does not match required schema: ..." and reminders to call the tool.
 * The prompt itself is not echoed in the stream.
 */
function rejectionsOf(events: CliJson[]): string[] {
  const out: string[] = [];
  for (const e of events) {
    if (e.type !== "user") continue;
    const content = e.message?.content;
    const blocks: ContentBlock[] = Array.isArray(content) ? content : [{ type: "text", text: blockText(content) }];
    for (const b of blocks) {
      const text = b.type === "tool_result" ? (b.is_error ? blockText(b.content) : "") : b.type === "text" ? (b.text ?? "") : "";
      if (text.trim()) out.push(text.trim().slice(0, REJECTION_MAX_CHARS));
    }
  }
  return out;
}

/**
 * Parses the CLI's output: stream-json (one event per line, the last one the result) or a single
 * JSON result. Cost is 0: the subscription pays, not the API account.
 */
export function parseCliOutput(stdout: string, requestedModel: string): CliResult {
  let events: CliJson[];
  try {
    events = stdout
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as CliJson);
  } catch {
    try {
      events = [JSON.parse(stdout) as CliJson];
    } catch {
      throw new Error(`Unexpected output from claude -p: ${stdout.slice(0, 300)}`);
    }
  }
  const data = events.findLast((e) => e.type === "result") ?? events.at(-1) ?? {};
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
  return { text: data.result.trim(), usage, model, structured: data.structured_output, numTurns: data.num_turns, rejections: rejectionsOf(events) };
}

/** One line for the log when a schema call needed more than the normal turns, else null. */
export function retryWarning(result: CliResult): string | null {
  if ((result.numTurns ?? 0) <= SCHEMA_CALL_TURNS && !result.rejections.length) return null;
  const why = result.rejections.length ? result.rejections.map((r) => r.replace(/\s+/g, " ")).join(" | ") : "no rejection message";
  return `claude -p (${result.model}): ${result.numTurns ?? "?"} turns, ${result.rejections.length} rejection(s): ${why}`;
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
    const warning = req.schema ? retryWarning(result) : null;
    if (warning) console.warn(warning);
    return result;
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
