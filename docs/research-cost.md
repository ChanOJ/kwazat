# Research cost and caches

How a research section spends money, what is cached, and how to iterate on a playbook without
paying again for the same press articles.

## Where the money goes

Per section with the default config (Brave, Sonnet for notes, Haiku for the rest), measured on
local runs from 2026-11-11 to 2026-11-20 (about $0.12 to $0.15 per section):

| Stage | Model / service | Share of a section's cost |
|---|---|---|
| notes | Sonnet, ~40-50k input tokens (search results + fetched pages) | ~80-85% |
| search | Brave, $0.005 per query, 4 queries | ~14% |
| plan, triage, extraction | Haiku | under 5% together |
| fetch | KwazatBot | free |

Those runs only recorded the total; the split above is derived from their token counts and the
prices in `claude.ts`. Runs now store the exact split in `section_runs.usage.stages` (`plan`,
`search`, `triage`, `notes`, `extraction`, or `research` with `--search-provider anthropic`).

So the notes step dominates: reusing the gathered sources saves the Brave queries, and reusing
the notes is what saves real money.

## Cache layers

| Layer | Table | Key | Reused when |
|---|---|---|---|
| Search results | `search_cache` | provider, normalized query, language, country, count | same query within the retention |
| Fetched pages | `page_cache` | normalized URL | within the retention and the publisher still allows AI processing |
| Corpus (plan, search, triage, fetch) | `research_corpora` | `gatherHash` + the subject | younger than the section's `ttl_days` |
| Notes | `section_runs.research_notes` | `notesHash` + corpus id | younger than the section's `ttl_days` |
| Items | `facts`, `relations` | `sectionHash` | the section is up to date: nothing runs |

Which playbook field belongs to which key is documented in the header of
`playbooks/person.yaml` and in `playbook.ts`. In short: `search_topic`, sources and budgets
gather again; `instructions`, `scope` and `style` only re-write notes; `item_schema` and
relations only re-extract. A section without `search_topic` gives its instructions to the
planner, so rewording them gathers again: give every section a `search_topic`.

Retention (days, `KWAZAT_SEARCH_CACHE_DAYS`, `KWAZAT_PAGE_CACHE_DAYS`,
`KWAZAT_CORPUS_CACHE_DAYS`): 90 / 90 / 365 with the local PGlite database, 3 / 2 / 30 with a
remote `DATABASE_URL` (staging, production). Expired rows are deleted at each run.

`page_cache` holds third-party article text: it stays in the database (git-ignored `.data/` in
development), never goes into git or eval reports, and is never filled for a publisher refusing
AI processing. The publisher's policy (registry, robots.txt, TDMRep) is checked again before
every use of a cached page or a stored corpus, so a later opt-out takes effect at once.

## Iterating cheaply on a section

1. Gather once (paid: planner, Brave, triage, notes, extraction):

   ```bash
   pnpm research "Rammstein" --type band --sections members_conduct
   ```

2. Edit the section's `instructions` (or the playbook `style`) and run again: the corpus is
   reused, only the notes and the extraction are paid. Editing `item_schema` only pays the
   extraction (Haiku at high effort, 1 to 2 cents).

3. To be sure nothing is gathered again, even after editing `search_topic` or the sources,
   replay the stored corpus:

   ```bash
   pnpm research "Rammstein" --type band --sections members_conduct --frozen-corpus
   ```

   It never calls the planner or Brave (no Brave key needed) and fails a section that has no
   stored corpus yet. `KWAZAT_FROZEN_CORPUS=1` does the same for a whole session.

4. Draft the wording with a cheaper notes model, then check the final version with Sonnet:

   ```bash
   pnpm research "Rammstein" --type band --sections members_conduct --frozen-corpus --research-model claude-haiku-5-5
   ```

5. Run every Claude call (plan, triage, notes, extraction) through the local Claude Code CLI
   instead of the API: they are then billed to the developer's Claude Code subscription, and only
   the search provider (Brave) stays paid:

   ```bash
   pnpm research "Rammstein" --type band --sections members_conduct --llm-backend claude-cli
   ```

   Local runs by a developer only (`KWAZAT_LLM_BACKEND=claude-cli` does the same; the worker
   refuses it). Needs `claude` signed in with a subscription (`claude`, then `/login`, once; check
   with `claude auth status`: `authMethod` must be `claude.ai`, not the Console). Each call runs
   `claude -p --safe-mode` in an empty temporary folder (no CLAUDE.md, skills, hooks, settings or
   output style), with an allowlisted environment (no `ANTHROPIC_API_KEY`, or it would bill the
   API, and nothing from a calling agent session), our system prompt, no tools or MCP servers,
   nothing saved; structured steps pass their schema with `--json-schema`. Results are the same
   models', so they are cached and reused like API results; `section_runs.usage` keeps the token
   counts with a cost of 0. Not available with `--search-provider anthropic`. Watch the plan's
   limits during long runs: if "extra usage" is enabled on the account, going past them is billed.

   Several subjects in parallel, in one process (PGlite accepts a single process):

   ```bash
   pnpm research --names-file subjects.txt --concurrency 4 --llm-backend claude-cli
   ```

   One name or Q-id per line (`#` comments); prefer Q-ids, an ambiguous name is skipped. Each
   subject's sections run in order; the log prints tokens per section and per subject. Brave
   requests are spaced for the whole process (`KWAZAT_BRAVE_MIN_INTERVAL_MS`, default 1100). The
   run prints a stop file: creating it lets the subjects in progress finish and starts no new one.

6. When the sources themselves should change (new articles, new queries), rebuild the corpus,
   bypassing the search and page caches:

   ```bash
   pnpm research "Rammstein" --type band --sections members_conduct --refresh-corpus
   ```

`--force` re-runs the notes and the extraction of an up-to-date section, but still reuses the
stored corpus.

## Extraction: model, effort and item granularity

The extraction turns the notes into items. It is cheap but was unstable: on identical notes,
Haiku at low effort returned 6 to 11 items, because nothing defined what an item is (one per
case, or one per decision, penalty or acquittal). `EXTRACTION_SYSTEM` now asks for one item per
matter (as `docs/design/bands.md` and the probity score count matters), with every decision,
penalty, appeal and response inside it.

`pnpm extraction-bench` re-runs the extraction alone on notes stored in a copy of the local
database and scores each result against a fixed checklist of the notes' key details
(`eval/extraction/person-Q329.yaml`: 20 details for ongoing_cases, 27 for controversies; a detail
counts when one item holds it). It calls `claude -p` (subscription quota), stores nothing, and
`--score <dir>` re-scores saved runs for free. Use absolute paths (pnpm runs it in the package):

```bash
cp -R .data/pglite /tmp/kwazat-bench-db
pnpm extraction-bench --db /tmp/kwazat-bench-db --subject Q329 --out /tmp/kwazat-bench --configs claude-haiku-5-5:low,claude-haiku-5-5:high
```

Results on 2026-12-11 (Q329 notes of the same day, 3 runs per config and section, through
`claude -p`; tokens are means per call, cost is the API price for comparison):

| Config | Items, ongoing / controversies | Coverage, ongoing / controversies | Tokens in / out | Calls with a retry | Time per call | API cost per section |
|---|---|---|---|---|---|---|
| Haiku low, old prompt | 5-7 / 10-11 | 73% / 80% | 17k / 8k | 2 of 6 | 17-39 s | ~$0.006 |
| Haiku low, one item per matter | 4 / 8 | 82% / 95% | 23k / 12k | 3 of 6 | 17-75 s | ~$0.009 |
| Haiku high, one item per matter | 5 / 8 | 97% / 99% | 21k / 22k | 2 of 6 | 57-112 s | ~$0.014 |
| Sonnet low, one item per matter | 5 / 8 | 90% / 96% | 11k / 4k | 0 of 6 | 15-30 s | ~$0.07 |

- The rule fixes the item count (no spread across runs for any model) and raises coverage by 9
  to 15 points, for about the same tokens.
- Haiku at high effort keeps nearly every detail (at most one missed per run);
  its thinking doubles the output tokens and the time. Sonnet at low effort uses the fewest
  tokens and never retried, but had one run that dropped 6 of 20 details, and costs about five
  times more on the API (the notes call is ~$0.10 per section).
- Every `claude -p --json-schema` call takes at least 2 turns (the answer is a tool call, then a
  short final turn; inferred from the constant input of 2-turn calls). A third or fourth turn is the CLI re-asking after it rejected the JSON: input then
  grows by 14-23k tokens per extra turn and output roughly doubles. That retry, not the model,
  makes most of the token spread above.

Decision (2026-12-11): the one-item-per-matter rule, and Haiku at high effort for the extraction
(`EXTRACTION_EFFORT` in `claude.ts`; under 2 cents per section on the API, streamed with a 32k
`max_tokens` for the thinking). Sonnet is not worth its price here. The API path at high effort
was not measured: the benchmark ran through `claude -p` only.

## Not done yet

- `pnpm eval` uses a fresh database per run, so it does not benefit from these caches; the
  Message Batches API (half price, results within 24 hours) would suit it, as it has no user
  waiting.
- With `--search-provider anthropic`, search and notes are one call: only the notes reuse
  applies.


## Testing a change that needs a real research run

Iterating on a section's wording: after one real run, `--frozen-corpus` replays the stored
sources (no planner, no Brave) and only pays notes + extraction; see `docs/research-cost.md`.

Only on the user's word, and say it costs money. Start the app from the worktree you are
changing, in a terminal outside your sandbox (keys come from `pass-cli`), on a fresh
DB each time: `KWAZAT_DB_DIR=.data/pglite-checkN pnpm app`, then open a browser on
`/search?q=...&dev=gloubi`. Restart the server after any migration. Check `lsof -iTCP:<port> -sTCP:LISTEN` first and stop stale servers. A worktree's
`.data` may hold fake seed data: don't mix it with real runs.
