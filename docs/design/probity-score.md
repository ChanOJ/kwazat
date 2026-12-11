# Person notes: probity and conduct, proposal v0

Status: **draft for discussion** (2026-12-11). Calibrated on Wikipedia (French) only; worked examples in `eval/reports/probity-examples-2026-12-11.md` (git-ignored: named
people with uncalibrated scores do not belong in a public repository).

## 0. What changes compared with earlier decisions

- `red-lines.md` section 0 (Q1, Q4) said: no 0-5 number in v1, because a number needs weights and
  weights are editorial choices. This proposal brings numbers back (two notes, section 3), so it must keep editorial
  choices few, fixed, public and tied to objective inputs: the maximum penalty set by law, the
  procedural stage, the person's role. The remaining choices are the constants below.
- **Generic rules only** (decided 2026-12-11): the score runs on hundreds or thousands of people,
  so no rule names a person, a case or a country's particular affair. Besides the weights, the
  only rules allowed are generic ones, such as "when in doubt about X, do Y to confirm or rule it
  out". A manual review that settles one person's matter must be expressible as such a rule, or
  it changes nothing.
- Alerts ("far right", "sexual violence"...) stay **red lines**: chosen by each user, evaluated on
  the device, never a Kwazat label. Both notes are the same for everyone and says nothing
  about opinions or party.
- Counsel review (press law, GDPR Art. 10) is still required before publishing a score on a named
  person; more so during an election campaign.

## 1. Unit: one matter

A fact is **one matter** (one affair) for one person. Procedural stages are states of the same
matter, not separate facts: an appeal ruling replaces the first-instance ruling. A matter that is
also handled by a regulator, a parliament or the press counts once: its M is the higher of its
latest official stage and its press stage (a fresh investigation does not erase three press
investigations), except after an acquittal, where it is 0.
Related recovery orders (e.g. repaying the European Parliament) are part of the matter. Two
reports of the same facts (a later article, another account in the same investigation) are the
same matter.

**Campaign accounts** (decided 2026-12-11): a reimbursement decision (expenses held not
electoral, account approved after reformation, reimbursement reduced) finds no breach: shown, not
scored. A rejection for breaking a rule (spending cap, prohibited donation) or a referral to the
prosecutor is a finding (M 0.4), and the same breach later tried in court is the same matter.

**Civil decisions** are scored only when they find a fault or a breach (damages, injunction for an
unlawful act). A restitution without fault (an advance repaid for a cancelled event, a contract
unwound) is shown, not scored.

**Acts of state** (decided 2026-12-11, widened the same day): an official act of a head of state
or government, or of a minister, in office (a military or intelligence operation, a budget, a
decree, an appointment made within their powers) is a political decision, not a matter of personal
probity: shown, not scored, whatever its gravity (users judge it through their own red lines). A
complaint or an accusation against such an act changes nothing: it is scored only if a court
charges or convicts the person for it. The people who carried it out are judged on their own
sheets. Personal gain, or an act outside the office's powers (influence over a decision that is
not theirs to take), is not an act of state.

## 2. Formula

```
points(matter) = G x M x I          G: gravity, M: maturity, I: imputation
P              = sum of points over the person's matters, per note (see the cap below)
note           = 100 x 2^(-P / 5)   shown as a whole number from 0 to 100 (decided 2026-12-11)
```

- Every 5 points halve the note. A final conviction for an offence punishable by 10 years, with
  1 year of firm prison and ineligibility (8 points), gives 33/100 on its own.
- **Cap on matters not judged on the merits** (decided 2026-12-11): matters with M below 0.6 (no
  conviction, settlement or sanction: complaints, investigations, charges, dismissals, press)
  add up to 5 points at most per note, so they can halve a note at most. Without it, 30
  accusations outweighed a final conviction for a death.
- The note never reaches 0 exactly and never goes negative; it never "recovers" from more facts.
- **100 means "no scored fact in published data"**, never "clean" (same rule as red lines). A
  sheet not researched, or with sections pending review, shows no note at all.

### G, gravity: from the law, not from an opinion

Base value from the **maximum penalty incurred** for the legal qualification (law in force at the
time of the facts; other countries map by their own maximum in years):

| Maximum penalty | G | Examples (France) |
|---|---|---|
| 30 years or life | 10 | meurtre, assassinat |
| 15 to 20 years | 8 | viol (aggravated: 20 y), violences ayant entraîné la mort |
| 10 years | 6 | corruption, trafic d'influence, détournement de fonds publics, escroquerie en bande organisée, association de malfaiteurs aiming at those |
| 5 to 7 years | 4 | abus de biens sociaux, escroquerie, abus de confiance, fraude fiscale, recel; agression sexuelle |
| 1 to 3 years | 2 | financement illégal de campagne, rébellion, provocation publique à la haine, false asset declaration; harcèlement sexuel or moral |
| Fine only | 1 | diffamation, injure (non aggravated), also when a civil court finds them (decided 2026-12-11: the plaintiff, not the person, chooses the civil route) |
| Petty offence, civil liability only | 0.5 | traffic offences, civil damages (copyright, missing legal notices, abusive procedure) |
| Administrative sanction by an independent regulator | G of the equivalent offence (e.g. market manipulation 5 y: 4; broadcast insult: 1); 1 when there is none | AMF, Arcom, CNIL, competition authority. Not the fine amount: fines scale with the company's size |

Plus, on a conviction only, what the court itself pronounced (decided 2026-12-11): **+1 per year of
firm prison** (electronic tag and home detention included; at most +10), **+0.25 per year of
suspended prison** (sursis; at most +1), **+1** for ineligibility or loss of civic rights.

### M, maturity: how established the matter is

| Stage | M |
|---|---|
| Final conviction (cassation rejected, or no appeal) | 1.0 |
| Conviction on appeal, cassation pending | 0.8 |
| First-instance conviction, appeal pending | 0.6 |
| Settlement without a finding of guilt (CJIP, Belgian transaction pénale, US DPA/NPA, consent decree) | 0.6 |
| Final civil judgment, or uncontested administrative sanction | 1.0 (0.6 under appeal, 0.8 after an appeal ruling) |
| Sent to trial, or charged (mise en examen) | 0.3 |
| Charged for a press-law offence (diffamation, injure) | 0.1: in France the charge is automatic on a complaint with civil party |
| Finding of an independent authority without sanction (HATVP, Cour des comptes, CNCCFP) | 0.4 |
| Investigation targeting the person (enquête préliminaire, information judiciaire, témoin assisté) | 0.15 |
| Complaint or public accusation, reported by a tier 1 or 2 outlet | 0.1 (decided 2026-12-11: a 0 would ignore repeated accusations, e.g. many sexual-violence accusations against one person) |
| Dismissed without a judgment on the merits: classement sans suite, non-lieu, closed without charge, time-barred, not prosecuted because of immunity, proceedings ended by death before any judgment | 0.1 (decided 2026-12-11: like a complaint; most sexual-violence complaints end this way) |
| Death after a non-final judgment | the stage reached (e.g. 0.6 after a first-instance conviction) |
| Acquittal (relaxe, acquittement) or conviction overturned: a court judged the merits; amnesty | 0 (shown as cleared) |
| Press: one original investigation by a tier 1 or 2 outlet | 0.25 |
| Press: two independent original investigations, or one with published documentary evidence | 0.4 |
| Press: three or more, or two with documentary evidence | 0.5 (cap: below a first-instance conviction) |

Complaints: distinct complainants for distinct facts are distinct matters (they add up); the
same complainant for the same facts is one matter. A complaint that leads to a later stage counts
at that stage only.

Press rules: an outlet repeating another one's story does not count as a new investigation; a
consortium (ICIJ) counts as one. For a revelation, G is the gravity of the offence it alleges; a
revelation that alleges no breach of a law or rule is a **controversy**: shown, not scored. The
person's denial and right of reply are always shown next to it.

**Sources and doubts** (decided 2026-12-11): only outlets of the source registry count. A matter
known only from an outlet outside it is shown, not scored, and queued for a re-check. When there is
a doubt, the pipeline looks it up before scoring rather than guessing:

- a trial, hearing or appeal whose date has passed with no outcome reported: search for the
  outcome; if none is found, score the last confirmed stage with low confidence;
- an announced complaint: search for its filing; if none is found, it is a public accusation;
- a matter that may duplicate another one (same facts, same reporting): compare dates, parties and
  sources; merge when they match.

### I, imputation: who is concerned

| Role | I |
|---|---|
| The person (defendant, author, or named as having acted) | 1.0 |
| A legal entity the person led or controlled at the time of the facts (company, party, association), sanctioned or sued without a personal charge (also when the person is only named as part of a group, e.g. "the family", with no act of their own alleged) | 0.5 |
| Anyone else: relatives, associates, staff, entities the person did not lead | 0 (shown under "around them"; covered by entity red lines) |

A matter counts once, with the highest I that applies.

## 3. Two notes, computed separately (decided 2026-12-11, redefined the same day)

Each matter goes to exactly one note, by where it stands; both notes use the same formula and
tables.

- **Probity**: every matter that reached a court, a prosecutor or a regulator, whatever the topic
  (money, violence, sexual violence, defamation...): complaint, investigation, charge, trial,
  conviction, settlement, regulator decision or finding, dismissal. A conviction for violence
  therefore lowers probity.
- **Conduct**: matters known only from the press or from public accusations (no complaint, no
  proceedings). Controversies that allege no breach of a law or rule stay shown, not scored.

A matter moves from conduct to probity as soon as a complaint is filed or proceedings open. Topics
(`topics[]`) still describe what a matter is about and feed the user's red lines.

## 4. Open questions

1. **Time**: should old matters weigh less? Proposal if yes: by the date of the facts, 1.0 up to
   10 years, 0.5 up to 20, 0.25 beyond. Not applied in v0.
2. **Press cap 0.5**: with the redefinition, press-only matters weigh little (every conduct
   note of the examples is 4 or more). Raise the cap, or keep it below a first-instance conviction?
3. **Halving constant 5**: 4 is harsher (one serious final conviction gives 21/100), 6 milder (35/100).
4. **Settlements at 0.6**: same weight as a first-instance conviction. US practice ends many cases
   this way, which argues for keeping them close to a conviction.
5. **Imputation 0.5 for led entities**: fair for a party president or chief executive; too high for
   a large company where the leader had no known role?
6. **Countries**: maximum-penalty classes and procedural stages need a mapping per legal system
   (felony/misdemeanour, plea deals, grand jury indictment...).

## 5. Next step, once validated

Exhaustive research per person, reusing what exists (source registry and tiers, Wikidata
resolution, research and verification pipeline): convictions, settlements, charges,
investigations, regulator decisions, press investigations. Each matter stored with the fields the
formula needs: qualification and maximum penalty, stage and date, sentence (firm prison,
ineligibility), role, independent investigations counted, topics.
