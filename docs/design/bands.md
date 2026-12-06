# Bands: design decisions

Bands (entity type `band`, merged 2026-11-20/21) are searched in the same box as people.

- **Sheet**: identity and members from Wikidata (P527 members, dates in qualifiers). Research
  sections cover the group itself (`legal_proceedings`, `investigative_revelations`,
  `controversies`) plus `members_conduct`: serious matters of members and the group's reaction
  `group_response` (distanced, supported, no_public_position, unclear). One item per matter; keep
  members' matters out of the group sections and `group_response` structured.
- **Severity icons** 🔴🟠🟡◯ follow a legal-status ladder: high = final conviction; medium = charges,
  trial, appeal or investigated allegations; low = civil or reputational; cleared = closed,
  acquitted, overturned. The empty circle is deliberate: green would read as positive.
- **Planned rating** (not built, no score scale exists yet): `Y_final = Y + P * max(0, X - Y)`,
  X = member's rating, Y = band's own, P from `group_response` (distanced 0, supported 1, no
  position or unclear 0.5, worst matter per member). A per-member weight (frontperson) may come
  later. Motivation: a band's note should depend on its members' conduct and on whether the band
  distances itself (e.g. Till Lindemann and Rammstein).
- **Names shown**: English Wikipedia title, else Wikidata `mul` label, else `en` (Q155687 is
  "Christian Lorenz", not "Flake").
