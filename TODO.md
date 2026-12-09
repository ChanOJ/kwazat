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
- **Digital products privacy source** (2026-12-03): unlock-my-data.com was suggested as open data for a future
  privacy rating of digital products (e.g. WhatsApp vs Signal). Not opened yet: check its
  content and reuse licence before any use (see `sources/README.md` for the licence rule).
- **Red lines v1, step 3: verdict on the sheet** (2026-11-21): evaluation (PR #49) and the
  encrypted settings page (PR #50) are merged; the read side on the sheet is not started. Plan:
  `docs/design/red-lines.md`, section 6 "First version (v1)", step 3.
