import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { openDb, type Db } from "@kwazat/db";
import { searchKnownEntities, wikidataCandidates } from "./names.ts";
import { addUsage, describeConfig, emptyUsage, formatCost, resolveConfig, type Usage } from "./claude.ts";
import { runEval } from "./eval.ts";
import { updateIndices } from "./indices.ts";
import { checkAccess } from "./access.ts";
import { gatherUnit, loadPlaybook, type ResearchSection } from "./playbook.ts";
import { countryCodesOf, findEntityByWikidataId, loadSheet, newGroupWork, resolve, runSection, subjectOf, upsertEntity } from "./pipeline.ts";
import { planSection } from "./research.ts";
import { loadRegistry, selectSources } from "./sources.ts";
import { renderSheet } from "./sheet.ts";
import { summarizeTrust, updateTrust } from "./trusttxt.ts";

const RUN_OPTIONS =
  "[--research-model M] [--extract-model M] [--effort low|medium|high] [--max-searches N] [--max-fetches N] [--source-mode auto|restricted|preferred] [--search-provider brave|brave-context|anthropic] [--llm-backend api|claude-cli]";
const USAGE = `Usage:
  research <name|Q-id> | --names-file F [--concurrency N] [--type person|band] [--pick N] [--sections a,b] [--force] [--frozen-corpus | --refresh-corpus] [--identity-only] ${RUN_OPTIONS}
      --force           re-run notes and extraction even when up to date (the stored corpus is reused)
      --frozen-corpus   dev replay: reuse the stored corpus, never call the planner or the search provider
                        (also KWAZAT_FROZEN_CORPUS=1)
      --refresh-corpus  gather the corpus again (planner, search, triage, fetch), bypassing the caches
      --llm-backend claude-cli  every Claude call (plan, triage, notes, extraction) through the local
                        \`claude -p\` (Claude Code subscription) instead of the API; local runs only
                        (also KWAZAT_LLM_BACKEND)
      --names-file F    research every subject of F (one name or Q-id per line, # comments),
                        --concurrency N subjects at a time (default 1); create the stop file it
                        prints to start no new subject
  sheet <name|Q-id> [--type person|band] [--pick N] [--all]
  lookup <name> [--type person|band]  (name search: known entities, then cached Wikidata candidates)
  migrate                      (applies pending database migrations; run once per deploy)
  sources <name|Q-id> [--type person|band] [--pick N] [--sections a,b]
  plan <name|Q-id> | --names-file F [--type person|band] [--sections a,b] ${RUN_OPTIONS}
                               (planner dry run: Wikipedia leads and queries per section, no search;
                               free with --llm-backend claude-cli)
  indices                      (downloads country indices into sources/countries.json)
  reach                        (lists registry domains the web tools cannot reach)
  trust                        (reads the trust.txt of registry domains into sources/trust.json)
  eval [person] [--only "Name"] [--sections a,b] ${RUN_OPTIONS}`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    type: { type: "string", default: "person" },
    pick: { type: "string" },
    sections: { type: "string" },
    force: { type: "boolean", default: false },
    "frozen-corpus": { type: "boolean", default: false },
    "refresh-corpus": { type: "boolean", default: false },
    "research-model": { type: "string" },
    "extract-model": { type: "string" },
    effort: { type: "string" },
    "max-searches": { type: "string" },
    "max-fetches": { type: "string" },
    "source-mode": { type: "string" },
    "search-provider": { type: "string" },
    "llm-backend": { type: "string" },
    "names-file": { type: "string" },
    concurrency: { type: "string" },
    "identity-only": { type: "boolean", default: false },
    all: { type: "boolean", default: false },
    only: { type: "string" },
  },
});

const [command, ...rest] = positionals;
const query = rest.join(" ").trim();
const config = resolveConfig({
  researchModel: values["research-model"],
  extractModel: values["extract-model"],
  researchEffort: values.effort,
  maxSearches: values["max-searches"],
  maxFetches: values["max-fetches"],
  sourceMode: values["source-mode"],
  searchProvider: values["search-provider"],
  llmBackend: values["llm-backend"],
});
const sectionFilter = values.sections?.split(",").map((s) => s.trim());
const refreshCorpus = values["refresh-corpus"];
const frozenCorpus = !refreshCorpus && (values["frozen-corpus"] || process.env.KWAZAT_FROZEN_CORPUS === "1");

function selectSections(playbookSections: ReturnType<typeof loadPlaybook>["sections"]): ResearchSection[] {
  const research = playbookSections.filter((s): s is ResearchSection => s.method === "research");
  if (!sectionFilter) return research;
  const unknown = sectionFilter.filter((id) => !research.some((s) => s.id === id));
  if (unknown.length) throw new Error(`Unknown section(s): ${unknown.join(", ")}`);
  return research.filter((s) => sectionFilter.includes(s.id));
}

async function resolveOrExit(db: Db, playbook: ReturnType<typeof loadPlaybook>) {
  if (!query) throw new Error(USAGE);
  const result = await resolve(db, playbook, query, values.pick ? Number(values.pick) : undefined);
  if (result.kind === "not_found") {
    console.error(`No ${playbook.label.toLowerCase()} found for "${query}".`);
    await db.close();
    process.exit(1);
  }
  if (result.kind === "ambiguous") {
    console.error(`Several matches for "${query}". Re-run with --pick N:`);
    result.candidates.forEach((c, i) =>
      console.error(`  ${i + 1}. ${c.label} (${c.wikidataId}) — ${c.description ?? "no description"}${c.birthDate ? `, born ${c.birthDate}` : ""}`),
    );
    await db.close();
    process.exit(2);
  }
  return result.wikidataId;
}

/** Fails early with a hint instead of letting every section fail on authentication. */
function assertApiKey() {
  // A frozen corpus never calls the search provider.
  if (config.searchProvider.startsWith("brave") && !frozenCorpus && !process.env.BRAVE_SEARCH_API_KEY) {
    throw new Error(
      "BRAVE_SEARCH_API_KEY is not set. Create a key at https://api-dashboard.search.brave.com, store it in Proton " +
        "Pass (vault Kwazat, item brave-search-api-key) and uncomment its line in secrets.env, or use --search-provider anthropic.",
    );
  }
  if (config.llmBackend === "claude-cli" || process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) return;
  throw new Error(
    "ANTHROPIC_API_KEY is not set. Run through the root scripts (pnpm research / pnpm eval), which inject it " +
      "from Proton Pass via secrets.env, or export it in CI from the repository secrets.",
  );
}

type Outcome = Awaited<ReturnType<typeof runSection>>;

/** Model tokens of a usage, for runs billed to a subscription (cost 0) as well as API runs. */
const formatTokens = (u: Usage) =>
  `${Math.round((u.inputTokens + u.cacheWriteTokens + u.cacheReadTokens) / 1000)}k tokens in, ${Math.round(u.outputTokens / 1000)}k out`;

function describeOutcome(outcome: Outcome): string {
  if (outcome.status === "skipped") return `skipped (${outcome.reason})`;
  if (outcome.status === "failed") return `FAILED: ${outcome.error}`;
  return (
    `${outcome.corpusReused ? "corpus reused, " : ""}${outcome.notesReused ? "notes reused, " : ""}${outcome.facts} facts, ${outcome.relations} relations (${outcome.needsReview} to review) · ` +
    `${formatCost(outcome.usage)} · ${formatTokens(outcome.usage)} · ${(outcome.durationMs / 1000).toFixed(0)}s`
  );
}

/**
 * Research a list of subjects, `concurrency` at a time, in this one process (PGlite accepts a
 * single process; its queries are serialized, the waits on Claude and the search provider are
 * not). Each subject's sections run one after the other. Creating the stop file lets the subjects
 * in progress finish and starts no new one.
 */
/**
 * Planner dry run: for each subject and section, the Wikipedia leads and the queries the
 * gathering would search, without searching (no search provider call, no corpus stored).
 */
async function planSubjects(db: Db, playbook: ReturnType<typeof loadPlaybook>, registry: ReturnType<typeof loadRegistry>, subjects: string[]) {
  if (config.llmBackend !== "claude-cli" && !process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) {
    throw new Error("ANTHROPIC_API_KEY is not set: use --llm-backend claude-cli (subscription) or the root scripts.");
  }
  let total = emptyUsage();
  for (const name of subjects) {
    const resolved = await resolve(db, playbook, name, values.pick ? Number(values.pick) : undefined);
    if (resolved.kind !== "resolved") {
      console.log(`\n# ${name}: ${resolved.kind === "ambiguous" ? "ambiguous, use a Q-id" : "not found"}`);
      continue;
    }
    const entity = await upsertEntity(db, resolved.wikidataId, playbook.entity_type as "person" | "band"); // checked by main()
    const subject = subjectOf(entity);
    console.log(`\n# ${entity.label} (${resolved.wikidataId})`);
    let leadsShown = false;
    // A corpus group is planned once, for all its sections.
    const planned = new Set<string>();
    for (const member of selectSections(playbook.sections)) {
      const { section, config: unitConfig } = gatherUnit(playbook, member, config);
      if (planned.has(section.id)) continue;
      planned.add(section.id);
      const sources = selectSources(registry, {
        countryCodes: countryCodesOf(entity),
        types: section.source_types,
        sensitive: section.sensitive,
        mode: config.sourceMode,
        skipUnreachable: false,
      });
      const out = await planSection(section, subject, unitConfig, sources, { log: (line) => console.error(`  ${line}`) });
      total = Object.values(out.stages).reduce(addUsage, total);
      if (out.allLeads && !leadsShown) {
        leadsShown = true;
        console.log(`\n## Leads (${out.allLeads.length})`);
        for (const l of out.allLeads) console.log(`- ${l.name}${l.year ? ` (${l.year})` : ""}, ${l.kind}: ${l.note}`);
      }
      console.log(`\n## ${section.id}${out.leads ? ` (${out.leads.length} leads: ${section.matter_leads!.join(", ")})` : ""}`);
      for (const q of out.queries) console.log(`- [${q.lang}${q.country ? `/${q.country}` : ""}] ${q.q}`);
    }
  }
  console.error(`\nPlanner dry run: ${formatCost(total)} · ${formatTokens(total)}; no search made.`);
}

async function researchBatch(db: Db, playbook: ReturnType<typeof loadPlaybook>, registry: ReturnType<typeof loadRegistry>, file: string, concurrency: number) {
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error(`Invalid --concurrency "${values.concurrency}"`);
  const subjects = readFileSync(file, "utf8")
    .split("\n")
    .map((l) => l.replace(/#.*/, "").trim())
    .filter(Boolean);
  assertApiKey();
  const stopFile = join(tmpdir(), "kwazat-research.stop");
  rmSync(stopFile, { force: true });
  console.error(`Config: ${describeConfig(config)} · ${subjects.length} subjects, ${concurrency} at a time`);
  console.error(`To stop after the subjects in progress: touch ${stopFile}`);
  const started = Date.now();
  let total = emptyUsage();
  let next = 0;
  let done = 0;
  const problems: string[] = [];

  async function one(subject: string) {
    const resolved = await resolve(db, playbook, subject);
    if (resolved.kind !== "resolved") {
      problems.push(`${subject}: ${resolved.kind === "ambiguous" ? "ambiguous, use its Q-id" : "not found"}`);
      return;
    }
    const entity = await upsertEntity(db, resolved.wikidataId, playbook.entity_type as "person" | "band"); // checked by main()
    let usage = emptyUsage();
    const groupWork = newGroupWork();
    for (const section of selectSections(playbook.sections)) {
      const outcome = await runSection(db, entity, playbook, section, config, registry, { force: values.force, frozenCorpus, refreshCorpus, groupWork });
      console.error(`\n[${entity.label}] ${section.id}: ${describeOutcome(outcome)}`);
      if (outcome.status === "failed") problems.push(`${entity.label} ${section.id}: ${outcome.error}`);
      if (outcome.status !== "skipped") usage = addUsage(usage, outcome.usage);
    }
    total = addUsage(total, usage);
    done++;
    const minutes = ((Date.now() - started) / 60_000).toFixed(0);
    console.error(`\n== ${entity.label} done (${done}/${subjects.length}, ${minutes} min): ${formatCost(usage)} · ${formatTokens(usage)} · run total ${formatTokens(total)}`);
  }

  async function lane() {
    while (next < subjects.length && !existsSync(stopFile)) {
      const subject = subjects[next++]!;
      try {
        await one(subject);
      } catch (err) {
        problems.push(`${subject}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, subjects.length) }, lane));
  console.error(`\nDone: ${done} of ${subjects.length} subjects · ${formatCost(total)} · ${formatTokens(total)}`);
  if (existsSync(stopFile)) console.error(`Stopped by ${stopFile}`);
  for (const p of problems) console.error(`  ! ${p}`);
}

async function main() {
  if (command === "eval") {
    assertApiKey();
    await runEval(rest[0] ?? "person", { config, only: values.only, sections: sectionFilter });
    return;
  }
  if (command === "reach") {
    assertApiKey();
    const domains = [...loadRegistry().files.values()].flatMap((f) => f.sources.map((s) => s.domain));
    const file = await checkAccess(domains);
    console.log(`${file.blocked.length} of ${domains.length} registry domains are not reachable by the web tools:`);
    console.log(file.blocked.map((d) => `  ${d}`).join("\n"));
    return;
  }
  if (command === "trust") {
    // Free: plain HTTP requests as KwazatBot, no API key.
    const sources = [...loadRegistry().files.values()].flatMap((f) => f.sources);
    const snapshot = await updateTrust(sources.map((s) => s.domain));
    const found = sources.filter((s) => snapshot.files[s.domain]);
    console.log(`${found.length} of ${sources.length} registry domains publish a trust.txt (sources/trust.json):`);
    const mark = (l: { domain: string; confirmed: boolean }) => `${l.domain} ${l.confirmed ? "(confirmed)" : "(not confirmed)"}`;
    for (const s of found) {
      const t = summarizeTrust(snapshot, s.domain)!;
      console.log(`\n${s.domain} · ${t.url}`);
      if (t.owners.length) console.log(`  controlled by: ${t.owners.map(mark).join(", ")} · registry owner: ${s.owner ?? s.owner_id ?? "none"}`);
      if (t.affiliations.length) console.log(`  belongs to: ${t.affiliations.map(mark).join(", ")}`);
      if (t.datatrainingallowed === false) {
        console.log("  datatrainingallowed=no (training only: does not restrict reading)");
      }
    }
    return;
  }
  if (command === "indices") {
    const file = await updateIndices();
    console.log(`Updated ${Object.keys(file.countries).length} countries:`);
    for (const src of file.sources) console.log(`  ${src.id} (${src.year}): ${src.url}`);
    return;
  }
  if (command === "migrate") {
    const db = await openDb({ migrate: true });
    await db.close();
    console.log(`Database migrated (${process.env.DATABASE_URL ? "Postgres" : "PGlite"}).`);
    return;
  }
  if (command === "lookup") {
    // Name search as the API will do it: known entities first, then cached Wikidata candidates.
    if (!query) throw new Error(USAGE);
    const db = await openDb();
    try {
      let t = Date.now();
      const known = await searchKnownEntities(db, query);
      console.log(`Known entities (${Date.now() - t} ms):`);
      for (const k of known) console.log(`  ${k.label} — ${k.description ?? ""} [${k.entityId}] score ${k.score.toFixed(2)}`);
      t = Date.now();
      const candidates = await wikidataCandidates(db, query, { kinds: [values.type === "band" ? "band" : "person"] });
      console.log(`Wikidata candidates (${Date.now() - t} ms):`);
      for (const c of candidates) console.log(`  ${c.label} (${c.wikidataId}) — ${c.description ?? ""}`);
    } finally {
      await db.close();
    }
    return;
  }
  if (command !== "research" && command !== "sheet" && command !== "sources" && command !== "plan") throw new Error(USAGE);

  const playbook = loadPlaybook(values.type);
  if (playbook.entity_type !== "person" && playbook.entity_type !== "band") throw new Error(`Playbook "${playbook.id}" is not supported yet`);
  const registry = loadRegistry();
  const db = await openDb();
  if (command === "plan") {
    try {
      const subjects = values["names-file"]
        ? readFileSync(values["names-file"], "utf8").split("\n").map((l) => l.replace(/#.*/, "").trim()).filter(Boolean)
        : [query || (() => { throw new Error(USAGE); })()];
      await planSubjects(db, playbook, registry, subjects);
    } finally {
      await db.close();
    }
    return;
  }
  if (command === "research" && values["names-file"]) {
    try {
      await researchBatch(db, playbook, registry, values["names-file"], Number(values.concurrency ?? 1));
    } finally {
      await db.close();
    }
    return;
  }
  const wikidataId = await resolveOrExit(db, playbook);
  try {
    if (command === "sources") {
      // Free: shows which sources each section would use for this subject (no LLM call).
      const entity = await upsertEntity(db, wikidataId, playbook.entity_type);
      console.log(`${entity.label} (${wikidataId}) · countries: ${countryCodesOf(entity).join(", ") || "none on Wikidata"}`);
      const listed = new Set<string>();
      for (const member of selectSections(playbook.sections)) {
        // A grouped section searches its corpus group's sources.
        const { section } = gatherUnit(playbook, member, config);
        if (listed.has(section.id)) continue;
        listed.add(section.id);
        const sel = selectSources(registry, {
          countryCodes: countryCodesOf(entity),
          types: section.source_types,
          sensitive: section.sensitive,
          mode: config.sourceMode,
          skipUnreachable: config.searchProvider === "anthropic",
        });
        console.log(`\n## ${section.id}: ${sel.mode} · files ${sel.countries.join(" + ")} · ${sel.sources.length} reachable sources` +
          (sel.uncovered.length ? ` · no registry for ${sel.uncovered.join(", ")}` : ""));
        for (const c of sel.flagged) {
          if (c.ruleOfLaw.low) console.log(`  ! ${c.name} rule of law: ${c.ruleOfLaw.reasons.join("; ")}`);
          if (c.pressFreedom.low) console.log(`  ! ${c.name} press freedom: ${c.pressFreedom.reasons.join("; ")}`);
        }
        console.log(sel.sources.map((s) => `  [${s.tier ?? "-"}] ${s.domain}`).join("\n"));
      }
      console.log("\n[-] unrated: no deciding evidence yet, confidence capped at medium (see sources/README.md)");
      return;
    }
    if (command === "sheet") {
      const entity = await findEntityByWikidataId(db, wikidataId);
      if (!entity) {
        console.error(`No sheet yet for ${wikidataId}. Run: pnpm research ${wikidataId}`);
        process.exit(1);
      }
      console.log(renderSheet(await loadSheet(db, entity.id), playbook, { includeUnreviewed: values.all }));
      return;
    }

    console.error(`Resolving identity from Wikidata (${wikidataId})...`);
    const entity = await upsertEntity(db, wikidataId, playbook.entity_type);
    console.error(`→ ${entity.label}: ${entity.description ?? ""}`);
    if (!values["identity-only"]) {
      assertApiKey();
      console.error(`Config: ${describeConfig(config)}${frozenCorpus ? " · frozen corpus" : refreshCorpus ? " · refresh corpus" : ""}`);
      let total = emptyUsage();
      const groupWork = newGroupWork();
      for (const section of selectSections(playbook.sections)) {
        process.stderr.write(`  ${section.id}... `);
        const outcome = await runSection(db, entity, playbook, section, config, registry, {
          groupWork,
          force: values.force,
          frozenCorpus,
          refreshCorpus,
        });
        console.error(describeOutcome(outcome));
        if (outcome.status !== "skipped") total = addUsage(total, outcome.usage);
      }
      console.error(`Total: ${formatCost(total)} · ${formatTokens(total)}`);
    }
    console.log(renderSheet(await loadSheet(db, entity.id), playbook, { includeUnreviewed: true }));
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
