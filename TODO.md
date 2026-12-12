# TODO

Open follow-ups not tracked elsewhere. Remove an item once it is done or has its own issue.

- **Faster staging deploys** (measured 3 min 40 s to 5 min 40 s per merge, 2026-11-21): skip the
  researcher image build when only `packages/app` or `web` changed, and enable a buildx layer
  cache in `.github/workflows/image.yml`. Target about 2 minutes. Do it together with deploying
  the web app (see `docs/infrastructure.md`, "Web app").
- **Per-PR preview environments** (2026-11-21, optional, after the web app is on staging): one Scaleway
  serverless container per PR at `pr-<n>.test.kwazat.fyi`, scaled to zero and deleted when the
  PR closes, for review on a phone or with others. Recommended database isolation: one schema
  per PR in the staging Serverless SQL database, not the shared staging schema (PR migrations
  must not touch staging data).
- **Remaining `claude -p` schema retries** (2026-12-11): with fine-grained tool streaming off,
  about 1 extraction call in 10 still takes a third turn because a `data` object misses a property
  or has an extra one (`docs/research-cost.md`, "Why the CLI rejected the JSON"). Options: accept
  extra properties for the CLI and strip them in code; measure with `pnpm extraction-bench` on more
  subjects first.
- **Digital products privacy source** (2026-12-03): unlock-my-data.com was suggested as open data for a future
  privacy rating of digital products (e.g. WhatsApp vs Signal). Not opened yet: check its
  content and reuse licence before any use (see `sources/README.md` for the licence rule).
- **Shared matters across sheets** (2026-12-11): a matter involving several people (an affair, a
  trial) should be one stored entity with a stable id and one short name (the press name, e.g.
  "Takieddine" on both Sarkozy's and Bruni's sheets), linked from each person's facts with their
  own role, stage and imputation. Today each section run stores its own facts per person, so the
  same affair gets different names. Needed before the probity score and its fact lists ship.
- **Probity doubt checks in the pipeline** (2026-12-11): the generic doubt rules of
  `docs/design/probity-score.md` ("Sources and doubts": missing outcome of a past trial, announced
  complaint never confirmed, possible duplicate) are applied by hand today. The manual pass found a
  2021 acquittal the legal research had missed. Add them as follow-up searches in the legal corpus
  group, then check the result on the 20-person probity set with `--frozen-corpus` where possible.
- **Semgrep findings already on main** (2026-12-12): `semgrep scan --config p/default` reports 22
  findings that CI ignores (it checks only what a pull request adds): actions pinned by tag
  instead of SHA (9), non-literal `RegExp` in researcher eval/bench/fetcher (5), Dependabot
  without cooldown (3), pnpm hardening settings (`minimumReleaseAge`, `trustPolicy`,
  `blockExoticSubdeps`), `secrets: inherit` in Deploy staging, and AES-GCM without an explicit
  tag length in `packages/app/src/lib/signup-secret.ts` (check this one first). Fix or ignore
  each with a reason, then drop the baseline.
- **Back to public** (2026-12-12): when the clean public repository is created, restore the
  GitHub environments (`staging` from `main`, `production` with owner approval on `v*` tags),
  the enforced ruleset, CodeQL default setup and secret scanning, and decide whether the
  gitleaks/Semgrep job stays.
- **Probity score and alerts beyond persons** (2026-12-11): after the person score
  (`docs/design/probity-score.md`) is validated, design test cases for other entity types:
  - band supporting a member convicted of violence (`group_response` = supported);
  - band supporting members accused of sexual violence without conviction: amber alert. Find a
    source for the claim that most sexual-violence complaints are dismissed or not prosecuted
    before using it as a rationale;
  - brand (retail chain) whose majority ownership chain leads to a person a user flags (needs the
    brand playbook and ownership walk, `red-lines.md` Q10);
  - institution (private school) with many reported cases of sexual violence and homophobia: needs
    an institution playbook.
- **Red lines v1, step 3: verdict on the sheet** (2026-11-21): evaluation (PR #49) and the
  encrypted settings page (PR #50) are merged; the read side on the sheet is not started. Plan:
  `docs/design/red-lines.md`, section 6 "First version (v1)", step 3.
