import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { callClaudeCli, cliEnv, parseCliOutput, type CliRunner } from "../src/claude-cli.ts";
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
  assert.deepEqual(env, { PATH: "/bin", HOME: "/h" });
});

test("a CLI error result (not signed in, quota) fails the section", () => {
  const notLoggedIn = JSON.stringify({ is_error: true, result: "Not logged in · Please run /login" });
  assert.throws(() => parseCliOutput(notLoggedIn, "m"), /Not logged in/);
  assert.throws(() => parseCliOutput("not json", "m"), /Unexpected output/);
});

test("notes backend: api by default, claude-cli on request, refused with Claude's web tools", () => {
  assert.equal(resolveConfig().notesBackend, "api");
  assert.equal(resolveConfig({ notesBackend: "claude-cli" }).notesBackend, "claude-cli");
  assert.throws(() => resolveConfig({ notesBackend: "other" }), /Invalid notes backend/);
  assert.throws(() => resolveConfig({ notesBackend: "claude-cli", searchProvider: "anthropic" }), /other than anthropic/);
});
