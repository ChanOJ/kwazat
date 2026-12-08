# Product decisions

Moved out of `AGENTS.md`; each decision keeps its date.

- **Environments** (decided 2026-11-18): dev local (PGlite), staging and prod on Scaleway, one
  project each, same OpenTofu module with different variables, both on Serverless SQL Database in
  phase 0 (move to Managed PostgreSQL together later, staging first). Never propose different
  resource types between staging and prod. Domains: `www.kwazat.fyi` is canonical (bare domain
  and kwazat.com redirect to it), staging is `test.kwazat.fyi`; DNS zones are managed in
  OpenTofu (registrar is only the registrar).
- **Login/signup**: `/login` = email + password, then second factor. `/signup` is its own page
  (email, password twice, live help, then 2FA setup), reached from a "Create account" button on
  `/login` (email and password travel in a 5-minute encrypted cookie limited to `/signup`) and
  from the profile menu. Keep signup on its own URL with `new-password` fields: password managers
  only offer aliases and generators on forms they recognise as signup. Do not merge it back
  into the login screen.
- **Content translation** (decided 2026-11-19): alpha content in English with a French UI is fine;
  machine translation of sensitive sections (convictions, ongoing cases, revelations) is
  acceptable until the end of the beta, to be raised again before public opening. More languages
  come one by one, on request. Plan: Wikidata labels first, then cached LLM translation of
  published facts per (fact, language, source hash); quotes and source titles stay in the
  original language. Don't block features on this. Details: `docs/design/content-localisation.md`.
- **Red lines**: not designed yet; the structuring proposal and its open questions are in
  `docs/design/red-lines.md`. Read it before any red-line work.
- **Bands** (entity type `band`, same search box as people): sheet, severity ladder (🔴🟠🟡◯, the empty
  circle is deliberate), planned member-based rating, display names: `docs/design/bands.md`. Keep
  members' matters out of the group sections and `group_response` structured.
