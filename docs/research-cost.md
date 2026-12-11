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
| leads, plan, triage, extraction | Haiku | under 5% together |
| fetch, Wikipedia leads | KwazatBot, MediaWiki API | free |

Those runs only recorded the total; the split above is derived from their token counts and the
prices in `claude.ts`. Runs now store the exact split in `section_runs.usage.stages` (`leads`,
`plan`, `search`, `triage`, `notes`, `extraction`, or `research` with `--search-provider anthropic`).

## Wikipedia leads and the planner

Sections with `matter_leads` (the legal and controversy sections) give the planner the matters
named in the subject's French and English Wikipedia articles: the sections on legal matters and
controversies, plus the introductions of the "Affaire X" articles they link to, read through
the MediaWiki API (free, KwazatBot user agent, shared Wikimedia throttle). One Haiku call per
subject and process turns them into a list (name, year, kind, short note), shared by the
sections. `matter_leads` lists the kinds a section takes, most relevant first (`conviction`,
`criminal_case`, `complaint`, `civil`, `regulatory`, `accusation`, `controversy`), so that the
sections do not all spend their budget on the same best-known affair. The planner takes its
leads in that order, one query each, until the budget is used (the list stops 3 leads past it,
for those it skips as off-topic), and keeps the last queries (up to 4 with a budget of 12 or
more, 2 from 6, 1 under 6)
for older or less-known matters Wikipedia may not name, one per kind of the section: older
convictions (convictions section only), complaints against the subject, civil suits, regulator
sanctions. Leads are never sources: Wikipedia stays excluded from the search results.
Limit: a matter Wikipedia mentions only in the prose of other sections (Giscard's accusation by
Helle Thorning-Schmidt) gives no lead.

Why: on 2026-12-11 the planner, left to its own knowledge, spent most queries on each subject's
best-known affair, with "2026"/"latest" in a third of them; 19 of the 24 matters French
Wikipedia had were never searched (`eval/reports/probity-missed-matters-2026-12-11.md`, local).
Cost: no extra Brave query (same budgets); one extra Haiku call per subject (about 10-20k input
tokens). Leads are not stored: a later run reads Wikipedia again, and a Wikipedia edit does not
change the corpus key.

Check what the planner would search, without searching (free with `--llm-backend claude-cli`):

```bash
pnpm plan Q329 --sections convictions,ongoing_cases --llm-backend claude-cli
```

## Corpus groups: the legal sections share one corpus and one notes call

Sections with the same `corpus_group` (playbook `corpus_groups`; for people, `legal`:
convictions, ongoing cases, investigative revelations, civil/administrative/regulatory
matters) are gathered once: one plan with the group's topic, leads and budget (20 searches,
10 pages), one corpus stored under the group id, and one notes call whose instructions hold one
part per member under its title. Each section then extracts from its own part
(`notesPart` in `claude.ts`; notes without the heading are used whole). The first section of a
subject to run pays the gathering and the notes; the others reuse them from the database, or
from the run's memory under `--force` or `--refresh-corpus`.

Why (`eval/reports/probity-missed-matters-2026-12-11.md`, local): each legal section planned on
its own and 28% of a subject's URLs came back in several sections, while civil suits,
regulator sanctions and administrative decisions fitted no section (the probity score counts
every matter that reached a court, a prosecutor or a regulator).

Budget per person: 20 + 6 + 5 + 6 = 37 searches at most (41 before, for one section less);
`--max-searches` and `--max-fetches` stay per section and are multiplied by the number of
members for a group (default 4 x 4 = 16 searches). Tokens: one notes call reads the group's
corpus (about 2.5 times a section's) instead of three calls, and writes the four parts
(`max_tokens` 16000 on the API). Editing one member's instructions makes the shared notes stale
for all members. Corpora stored before the groups are not reused: the first run regathers, and
`--frozen-corpus` fails for the group until then.

So the notes step dominates: reusing the gathered sources saves the Brave queries, and reusing
the notes is what saves real money.

### What the notes input is made of

Measured on the six person sections of Q329 (2026-12-11, `--llm-backend claude-cli`, about 370k
input and 99k output tokens): the notes calls take 31-50k input tokens each, the extractions
7-32k (and 3-21k output). `claude -p` adds almost nothing: about 700 cached tokens per call (its
own prefix), the rest is our prompt. In the notes prompt, per section:

| Part | Share |
|---|---|
| Brave extra snippets (up to 5 per result, 36-57 results) | 55-70% |
| `<document>` headers (URL, outlet, tier, date) | 11-13% |
| Titles and main snippets | 10% |
| Text of the pages read in full (0-4 pages, mostly 3-5k chars) | 0-23% |

So page text is not the main cost; the number of search results is. 28% of the results of a
subject come back in more than one section (convictions, ongoing cases, controversies...), and
each section's notes read them again.

### Trimming the notes documents

`passages.ts` trims the documents before the notes call, without dropping a fact:

- a page longer than 6,000 characters keeps its lead and the passages naming the subject (label,
  Wikidata aliases, surname; for bands the members), with one passage on each side; a page that
  never names the subject is kept whole;
- a sentence (60+ characters) already given by an earlier document of the section is dropped,
  and the document's `repeats` attribute lists those documents, so corroboration stays visible;
- an extra snippet of a page read in full is dropped when the page text contains it.

Measured on Q329 (2026-12-11, `--frozen-corpus --force --llm-backend claude-cli`, same stored
corpus as the run before the change; input = uncached + cache read + cache write tokens): notes
input 242.8k -> 225.7k (-7%, -17% on the section with a long page), notes output 31.1k -> 33.5k,
sources marked `verified` 100% in both runs. The notes kept the same findings (checked on
ongoing cases: same cases, same details, a few more).

### Do not drop the retrieved URLs from the extraction prompt

The extraction prompt lists every retrieved URL (36-57 per section, about 2k tokens). It looks
redundant (the notes carry the URLs, `verified` is computed in code), but an A/B test on the
same ongoing-cases notes (3 Haiku runs each, 2026-12-11) gave 11, 10 and 6 items with the list
and 5, 4 and 3 without, the shorter extractions dropping details (compensation owed to Libya,
loss of voting rights, the final Bismuth conviction). Keep the list.

The same test showed how much the extraction varied on identical input (6 to 11 items); the
item granularity rule and the effort chosen since are in "Extraction: model, effort and item
granularity" below.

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

   Brave bills from prepaid credit, under a monthly spending limit set on the Brave dashboard
   ("Usage by plan", "Credits used this month: $X / $limit"). The two are separate: once the
   month's spending reaches the limit, every query fails with `402` "Usage limit exceeded" even
   with credit left, and the sections in progress fail (2026-12-11: the $5 default limit stopped
   a run with credit remaining). Before a batch, check that credit and the month's remaining
   limit both cover it (about 30 queries, $0.15, per person for the four legal sections); raise
   the limit on the dashboard, then rerun only the failed sections with `--sections`.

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
  makes most of the token spread above. Fixed below.

### Why the CLI rejected the JSON

`claude -p --json-schema` gives the model a StructuredOutput tool whose input schema is ours. Unlike
the API's `json_schema` output format, the tool is not strict (no constrained decoding; strict mode
sits behind a CLI feature flag that is off), so the CLI checks the answer itself and, when it
fails, sends the error back and the model writes the whole answer again. `callClaudeCli` now reads
the CLI's `stream-json` output: the messages it sent back are kept as `rejections`, logged when a
call takes more than 2 turns, and listed by `pnpm extraction-bench` (which also keeps each call's
raw stream under `<out>/streams`).

On Q329 (Haiku high, 2026-12-11) two kinds of rejection showed up:

- "could not be parsed as JSON": 7 of the 10 rejected answers, mostly the 20-25 KB controversies
  answers. The cause is the CLI's fine-grained tool streaming (on by default with the Anthropic
  API): the tool input is streamed without the API checking it is valid JSON. Asking the model to
  avoid double quotes did not help (6 of 10 calls over 2 turns). `cliEnv()` now sets
  `CLAUDE_CODE_ENABLE_FINE_GRAINED_TOOL_STREAMING=false`, and this kind disappeared.
- Schema errors: a `data` object without one of its properties (`role`, `title`) or with one too
  many (`sources`, `source_note`). About 1 call in 10 still has one; not fixed (relaxing the
  schema for the CLI would need a normalisation step and loses the retry that fills the field).

Haiku high, 5 runs per section, Q329 notes of 2026-12-11 (tokens: means per call, in = input +
cache reads + cache writes):

| Setting | Calls over 2 turns | Tokens in / out, ongoing | Tokens in / out, controversies | Coverage, ongoing / controversies | Time per call |
|---|---|---|---|---|---|
| Fine-grained tool streaming on (before) | 4 of 10 | 14.1k / 19.4k | 40.5k / 32.9k | 94% / 100% | 92 s |
| Fine-grained tool streaming off | 2 of 10 | 13.6k / 17.2k | 22.1k / 26.3k | 100% / 100% | 77 s |

Totals for the 10 calls: input 273k -> 178k (-35%), output 262k -> 217k (-17%).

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
