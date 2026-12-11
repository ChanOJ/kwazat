# Kwazat: notes for coding agents

Neutral, sourced fact sheets on public figures and bands (brand/product later). Phase 0: researcher
CLI + a local-only web app. Product overview and "how a sheet is built": [README.md](README.md).
Global rules (language, push/merge workflow, `.gitignore` baseline, dev-server ports) live in the
user's global `AGENTS.md` and are not repeated here. In a fresh worktree, run `scripts/setup.sh` first
(installs dependencies; the harness session hook may call it too).

**This repository is public.** Never commit secrets, personal data, e-mails,
local paths, private notes, eval output, or third-party data without a redistribution licence
(`sources/countries.json` is git-ignored and regenerated with `pnpm indices`). Use "Kwazat" in code
and docs (`@kwazat/*`, `KWAZAT_*`, `KwazatBot`); the old name "Waza" must not come back.

## Layout (pnpm workspace, TypeScript, ESM, `tsx`)

| Path | What |
|---|---|
| `packages/db` | Drizzle schema + migrations, Postgres job queue. PGlite locally (`.data/pglite`), Postgres via `DATABASE_URL`. Engine-agnostic: plain Postgres migrations only |
| `packages/researcher` | Wikidata resolution, Claude research/extraction pipeline, severity, CLI (`src/cli.ts`), eval runner, worker |
| `packages/redlines` | Pure, deterministic red-line evaluation (`evaluate(rules, sheetGraph)`), shared by server and browser: no I/O, no dependencies. Design: `docs/design/red-lines.md` |
| `packages/app` | Next.js 16 + Better Auth + next-intl web app (login, signup, search, sheets). Messages in `packages/app/messages` |
| `web` | Static landing site (Caddy image, `web/public`), served on kwazat.fyi |
| `infra` | OpenTofu for Scaleway (`shared`, `envs/staging`, `envs/prod`, `modules/environment`), deploy scripts in `infra/scripts` |
| `playbooks` | One YAML per entity type (`person`, `band`): sections, instructions, schemas. Editing a section makes it stale on every sheet |
| `sources` | Source registry (trusted outlets per country), see `sources/README.md` |
| `eval` | Golden sets per playbook; `eval/reports` is git-ignored |
| `docs` | `infrastructure.md` (design and phases) |

Where to change what: `packages/researcher` pipeline `src/pipeline.ts`, `research.ts`, worker `src/worker.ts`,
severity `severity.ts`, Wikidata `wikidata.ts`; `packages/db` schema `src/schema.ts` (then `pnpm db:generate`),
queue `src/queue.ts`; `packages/app` routes in `src/app`, strings in `messages/`, dev tooling in `scripts/`
(`dev.ts`, `dev-proxy.ts`, `seed.ts`, `users.ts`).

Before changing X, read:
- red lines: `docs/design/red-lines.md`
- bands, severity, scoring: `docs/design/bands.md`
- content translation or UI language: `docs/design/content-localisation.md`
- research prompts, cost, `--frozen-corpus`: `docs/research-cost.md`
- environments, DNS, mail, deploys: `docs/infrastructure.md`
- sources and licences: `sources/README.md`

- CI and deploys, environments: `docs/infrastructure.md`. Product decisions (environments, login/signup,
  content translation, red lines, bands): `docs/design/decisions.md`.

## Commands (run from the repo root)

Free and local:

```bash
pnpm typecheck                              # all packages (app runs `next typegen` first)
pnpm test                                   # all packages, PGlite-backed, no network
pnpm --filter @kwazat/app typecheck         # one package (also: test; @kwazat/researcher, @kwazat/db)
pnpm db:generate                            # new Drizzle migration after editing packages/db/src/schema.ts
pnpm sheet / lookup / sources / trust       # read-only CLI helpers
```

- Commit the generated migration with the schema change. After a migration, restart any running
  dev server (a stale PGlite dir fails with "missing column").
- Researcher tests that hit Wikidata or Claude must stay mocked: tests must not cost money.

**Cost money or need secrets (via `pass-cli`, `secrets.env` holds only `pass://Kwazat/...`
references): never run them without the user's explicit OK, and never from a sandbox:**
`pnpm research`, `pnpm eval`, `pnpm reach`, `pnpm app` (starts the paid research worker), and
anything under `pnpm infra` (`infra/tofu.sh`, which includes `plan`). `pnpm migrate` against a
remote `DATABASE_URL` is deploy territory: ask first. Never touch `infra/envs/prod`, `tofu apply`
or `tofu destroy` on your own.

Exception, Claude Max quota only (decided 2026-12-11): a run whose only cost is the user's
subscription needs no OK while the plan has plenty of margin: `pnpm research --frozen-corpus
--llm-backend claude-cli`, planner dry runs, `pnpm extraction-bench`. Rule and thresholds in the
user's global `AGENTS.md` ("Claude Max quota"). Any run that sends Brave queries (`pnpm research`
without `--frozen-corpus`) or uses the API backend still needs the user's explicit OK.

Local dev server, URLs, ports and seeded accounts: see README section "Local development
(worktrees, URLs, accounts)". Pick a random free port in 3000-4000 when 3000 is taken.

Research runs, `--frozen-corpus` replays and their cost: `docs/research-cost.md`.

## Git and PRs (repo-specific)

- Auto-merge is disabled on ChanOJ/kwazat (`set_auto_merge` fails). Merging, when the user asks
  for it: wait for `gh pr checks <n>` to be green, then `gh pr merge <n> --merge` (merge
  commits, not squash), then sync local `main`.
- Parallel sessions each work in a worktree under `.claude/worktrees`. `next dev` writes an untracked
  `packages/app/AGENTS.md` (git-ignored): if `git worktree remove` still complains, check
  `git status` before using `--force`.
- Commit author is the GitHub noreply address. Check `git status` before `git add`.


## Conventions

- Code, comments, docs, commit messages and UI source strings are in English; the UI is localised
  through `packages/app/messages`. Inclusive wording in user-facing strings (skill `inclusive-writing`).
- Shared harness settings (read-only allowlist, session hook calling `scripts/setup.sh`, dev-server
  launch config) are committed; personal ones stay git-ignored. `pnpm app` binds `127.0.0.1` on purpose
  (`*.localhost` URLs via the dev proxy); the static `web` preview binds `0.0.0.0` (phone-reachable).
