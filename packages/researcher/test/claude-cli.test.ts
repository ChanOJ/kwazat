import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { callClaudeCli, cliEnv, parseCliOutput, retryWarning, type CliRunner } from "../src/claude-cli.ts";
import { resolveConfig } from "../src/claude.ts";

const request = { model: "claude-sonnet-5-5", effort: "medium" as const, system: "System rules.", user: "Documents..." };

const ok = JSON.stringify({
  type: "result",
  is_error: false,
  result: "  Notes about the subject.\n",
  usage: { input_tokens: 40_000, output_tokens: 1_200, cache_creation_input_tokens: 10, cache_read_input_tokens: 5 },
  modelUsage: { "claude-sonnet-5-5": {} },
  total_cost_usd: 0.1,
});

test("the CLI runs isolated: own system prompt, no tools, nothing saved, prompt on stdin", async () => {
  let seen: { args: string[]; stdin: string; cwd: string; env: Record<string, string> } | undefined;
  const run: CliRunner = async (args, stdin, { cwd, env }) => {
    seen = { args, stdin, cwd, env };
    assert.ok(existsSync(cwd), "runs in a fresh empty directory");
    return ok;
  };
  const result = await callClaudeCli(request, run);
  assert.equal(result.text, "Notes about the subject.");
  assert.equal(result.model, "claude-sonnet-5-5");
  assert.equal(result.usage.inputTokens, 40_000);
  assert.equal(result.usage.outputTokens, 1_200);
  assert.equal(result.usage.costUsd, 0, "the subscription pays, not the API account");
  assert.ok(seen);
  assert.equal(seen.stdin, "Documents...");
  const flag = (name: string) => seen!.args[seen!.args.indexOf(name) + 1];
  assert.equal(flag("--system-prompt"), "System rules.");
  assert.equal(flag("--model"), "claude-sonnet-5-5");
  assert.equal(flag("--effort"), "medium");
  assert.equal(flag("--tools"), "");
  for (const f of ["-p", "--safe-mode", "--setting-sources=", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence"]) assert.ok(seen.args.includes(f), f);
  assert.ok(!existsSync(seen.cwd), "the working directory is removed afterwards");
});

test("API credentials and agent-session variables are not passed to the CLI", () => {
  const env = cliEnv({ ANTHROPIC_API_KEY: "k", ANTHROPIC_AUTH_TOKEN: "t", CLAUDE_CODE_ENTRYPOINT: "x", PATH: "/bin", HOME: "/h" });
  assert.deepEqual(env, { PATH: "/bin", HOME: "/h", CLAUDE_CODE_ENABLE_FINE_GRAINED_TOOL_STREAMING: "false" });
});

test("a CLI error result (not signed in, quota) fails the section", () => {
  const notLoggedIn = JSON.stringify({ is_error: true, result: "Not logged in · Please run /login" });
  assert.throws(() => parseCliOutput(notLoggedIn, "m"), /Not logged in/);
  assert.throws(() => parseCliOutput("not json", "m"), /Unexpected output/);
});

test("LLM backend: api by default, claude-cli on request, refused with Claude's web tools", () => {
  assert.equal(resolveConfig().llmBackend, "api");
  assert.equal(resolveConfig({ llmBackend: "claude-cli" }).llmBackend, "claude-cli");
  assert.throws(() => resolveConfig({ llmBackend: "other" }), /Invalid LLM backend/);
  assert.throws(() => resolveConfig({ llmBackend: "claude-cli", searchProvider: "anthropic" }), /other than anthropic/);
});

test("a JSON schema is passed to the CLI and its structured output returned", async () => {
  const schema = { type: "object", properties: { read: { type: "array" } } };
  let args: string[] = [];
  const run: CliRunner = async (a) => {
    args = a;
    return JSON.stringify({ is_error: false, result: "", structured_output: { read: [2, 1] }, modelUsage: { "claude-haiku-5-5": {} } });
  };
  const result = await callClaudeCli({ ...request, model: "claude-haiku-5-5", schema }, run);
  assert.deepEqual(JSON.parse(args[args.indexOf("--json-schema") + 1]!), schema);
  assert.deepEqual(result.structured, { read: [2, 1] });
  // Without structured_output, the JSON text result is parsed.
  const fallback = await callClaudeCli({ ...request, schema }, async () => JSON.stringify({ is_error: false, result: '{"read":[3]}' }));
  assert.deepEqual(fallback.structured, { read: [3] });
});

/** A stream-json transcript: the answer rejected once by the CLI's validator, then accepted. */
const rejectedOnce = [
  { type: "system", subtype: "init", model: "claude-haiku-5-5" },
  { type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "StructuredOutput", input: { read: "2" } }] } },
  {
    type: "user",
    message: { content: [{ type: "tool_result", tool_use_id: "t1", is_error: true, content: "Output does not match required schema: /read: must be array" }] },
  },
  { type: "assistant", message: { content: [{ type: "tool_use", id: "t2", name: "StructuredOutput", input: { read: [2] } }] } },
  { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t2", content: "Structured output provided successfully" }] } },
  { type: "assistant", message: { content: [{ type: "text", text: "Done." }] } },
  { type: "result", is_error: false, result: "Done.", num_turns: 3, structured_output: { read: [2] }, modelUsage: { "claude-haiku-5-5": {} }, usage: { input_tokens: 9, output_tokens: 7 } },
]
  .map((e) => JSON.stringify(e))
  .join("\n");

test("stream-json output: the result line is parsed and the CLI's rejections are kept and logged", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  let args: string[] = [];
  const result = await callClaudeCli({ ...request, schema: { type: "object" } }, async (a) => {
    args = a;
    return rejectedOnce;
  });
  assert.equal(args[args.indexOf("--output-format") + 1], "stream-json");
  assert.ok(args.includes("--verbose"), "stream-json needs --verbose in print mode");
  assert.deepEqual(result.structured, { read: [2] });
  assert.equal(result.numTurns, 3);
  assert.equal(result.usage.outputTokens, 7);
  assert.deepEqual(result.rejections, ["Output does not match required schema: /read: must be array"], "successful tool results are not rejections");
  assert.equal(warn.mock.callCount(), 1);
  assert.match(String(warn.mock.calls[0]!.arguments[0]), /3 turns, 1 rejection\(s\): Output does not match required schema: \/read: must be array/);
});

test("a normal two-turn schema call logs nothing", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const twoTurns = JSON.stringify({ type: "result", is_error: false, result: "", num_turns: 2, structured_output: { read: [] } });
  const result = await callClaudeCli({ ...request, schema: { type: "object" } }, async () => twoTurns);
  assert.deepEqual(result.rejections, []);
  assert.equal(retryWarning(result), null);
  assert.equal(warn.mock.callCount(), 0);
  assert.match(retryWarning({ ...result, numTurns: 4 })!, /4 turns, 0 rejection\(s\): no rejection message/);
});
