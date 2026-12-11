/**
 * Extraction benchmark: runs the extraction step alone, several times and with several
 * model/effort configs, on research notes already stored in a local database, and scores each
 * result against a fixed checklist of the notes' key details (`eval/extraction/*.yaml`).
 *
 *   pnpm extraction-bench --db <copy of .data/pglite> --subject Q329 --out <dir>      (paid)
 *   pnpm extraction-bench --score <dir>                                              (free)
 *   pnpm extraction-bench --db <copy> --subject Q329 --check-notes                    (free)
 *
 * Calls go through `claude -p` (subscription quota, see claude-cli.ts); nothing is stored in the
 * database. Use a copy of the database (`cp -R .data/pglite <dir>`): PGlite allows a single process.
 * Each call's raw stream-json goes to `<out>/streams`: it shows the answers the CLI rejected.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { parse } from "yaml";
import { z } from "zod";
import { callClaudeCli, SCHEMA_CALL_TURNS, spawnRunner } from "./claude-cli.ts";
import { extractionRequest, EFFORTS, type Effort, type ExtractedFact } from "./claude.ts";
import { loadPlaybook, type ResearchSection } from "./playbook.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../..");

const Checklist = z.object({
  sections: z.record(
    z.string(),
    z.object({
      split: z.string().optional(),
      checks: z.array(z.object({ id: z.string(), description: z.string(), all: z.array(z.string()).min(1) })),
    }),
  ),
});
export type Checklist = z.infer<typeof Checklist>;
type SectionChecklist = Checklist["sections"][string];

/** Lowercase, accents removed, so that patterns stay plain ASCII. */
export const normalize = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** What a check is matched against: statement, date and structured data, not the source quotes. */
export const itemText = (f: Pick<ExtractedFact, "statement" | "fact_date" | "data">) =>
  normalize([f.statement, f.fact_date ?? "", JSON.stringify(f.data ?? {})].join(" "));

export type Score = { items: number; splitItems: number; covered: string[]; missing: string[]; coverage: number };

export function scoreExtraction(list: SectionChecklist, facts: Pick<ExtractedFact, "statement" | "fact_date" | "data">[]): Score {
  const texts = facts.map(itemText);
  const covered: string[] = [];
  const missing: string[] = [];
  for (const check of list.checks) {
    const res = check.all.map((p) => new RegExp(p, "i"));
    (texts.some((t) => res.every((re) => re.test(t))) ? covered : missing).push(check.id);
  }
  const split = list.split ? new RegExp(list.split, "i") : null;
  return {
    items: facts.length,
    splitItems: split ? texts.filter((t) => split.test(t)).length : 0,
    covered,
    missing,
    coverage: list.checks.length ? covered.length / list.checks.length : 1,
  };
}

/** Checks that every entry of the checklist matches the notes (one paragraph or list item at least for each regex). */
export function checkNotes(list: SectionChecklist, notes: string): string[] {
  const text = normalize(notes);
  return list.checks.filter((c) => !c.all.every((p) => new RegExp(p, "i").test(text))).map((c) => c.id);
}

type RunRecord = {
  config: string;
  label: string;
  section: string;
  run: number;
  model: string;
  numTurns: number | null;
  /** What the CLI told the model when it re-asked (schema errors, reminders); absent in older runs. */
  rejections?: string[];
  inputTokens: number;
  outputTokens: number;
  seconds: number;
  facts: ExtractedFact[];
  error?: string;
};

function loadChecklist(file: string): Checklist {
  return Checklist.parse(parse(fs.readFileSync(file, "utf8")));
}

async function loadNotes(dbDir: string, wikidataId: string, sectionIds: string[]) {
  const resolved = path.resolve(dbDir);
  if (resolved === path.join(repoRoot, ".data/pglite")) throw new Error("Use a copy of the database, not .data/pglite itself");
  const { openDb, schema, eq, and, desc } = await import("@kwazat/db");
  const db = await openDb({ dataDir: resolved, migrate: false });
  try {
    const [id] = await db.select().from(schema.entityIdentifiers).where(eq(schema.entityIdentifiers.value, wikidataId));
    if (!id) throw new Error(`No entity for ${wikidataId}`);
    const [entity] = await db.select().from(schema.entities).where(eq(schema.entities.id, id.entityId));
    const out: Record<string, { notes: string; retrievedUrls: string[]; startedAt: Date }> = {};
    for (const sectionId of sectionIds) {
      const [run] = await db
        .select()
        .from(schema.sectionRuns)
        .where(and(eq(schema.sectionRuns.entityId, id.entityId), eq(schema.sectionRuns.sectionId, sectionId), eq(schema.sectionRuns.isCurrent, true)))
        .orderBy(desc(schema.sectionRuns.startedAt))
        .limit(1);
      if (!run?.researchNotes) throw new Error(`No stored notes for ${wikidataId} ${sectionId}`);
      out[sectionId] = { notes: run.researchNotes, retrievedUrls: run.retrievedUrls, startedAt: run.startedAt };
    }
    return { label: entity?.label ?? wikidataId, notes: out };
  } finally {
    await db.close();
  }
}

export function report(records: RunRecord[], checklist: Checklist): string {
  const lines = ["| Config | Section | Items per run | Libya items | Coverage per run | Mean coverage | Input tok (mean) | Output tok (mean) | Runs over 2 turns |", "|---|---|---|---|---|---|---|---|---|"];
  const keys = [...new Set(records.map((r) => `${r.label}\u0000${r.section}`))];
  const missingCount = new Map<string, Map<string, number>>();
  for (const key of keys) {
    const [label = "", section = ""] = key.split("\u0000");
    const rs = records.filter((r) => r.label === label && r.section === section && !r.error);
    const list = checklist.sections[section];
    if (!list) throw new Error(`No checklist for section ${section}`);
    const scores = rs.map((r) => scoreExtraction(list, r.facts));
    const miss = missingCount.get(key) ?? new Map<string, number>();
    for (const s of scores) for (const m of s.missing) miss.set(m, (miss.get(m) ?? 0) + 1);
    missingCount.set(key, miss);
    const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
    const failed = records.filter((r) => r.label === label && r.section === section && r.error).length;
    lines.push(
      `| ${label} | ${section} | ${scores.map((s) => s.items).join(", ")}${failed ? ` (+${failed} failed)` : ""} | ${scores.map((s) => s.splitItems).join(", ")} | ${scores
        .map((s) => `${s.covered.length}/${list.checks.length}`)
        .join(", ")} | ${Math.round(mean(scores.map((s) => s.coverage)) * 100)}% | ${Math.round(mean(rs.map((r) => r.inputTokens)) / 100) / 10}k | ${
        Math.round(mean(rs.map((r) => r.outputTokens)) / 100) / 10
      }k | ${rs.filter((r) => (r.numTurns ?? 0) > SCHEMA_CALL_TURNS).length}/${rs.length} |`,
    );
  }
  lines.push("", "Details missed (count of runs):");
  for (const [key, miss] of missingCount) {
    const [label = "", section = ""] = key.split("\u0000");
    const list = [...miss].sort((a, b) => b[1] - a[1]).map(([id, n]) => `${id} ${n}`);
    lines.push(`- ${label} / ${section}: ${list.join(", ") || "none"}`);
  }
  const rejected = records.filter((r) => r.rejections?.length);
  if (rejected.length) {
    lines.push("", "CLI rejections (what the model was told before writing its answer again):");
    for (const r of rejected) lines.push(`- ${r.label} / ${r.section} #${r.run} (${r.numTurns} turns): ${r.rejections!.map((m) => m.replace(/\s+/g, " ")).join(" | ")}`);
  }
  return lines.join("\n");
}

async function main() {
  const { values } = parseArgs({
    options: {
      db: { type: "string" },
      subject: { type: "string", default: "Q329" },
      playbook: { type: "string", default: "person" },
      sections: { type: "string", default: "ongoing_cases,controversies" },
      checklist: { type: "string" },
      configs: { type: "string", default: "claude-haiku-5-5:low,claude-haiku-5-5:high,claude-sonnet-5-5:low" },
      runs: { type: "string", default: "3" },
      label: { type: "string", default: "" },
      system: { type: "string" },
      concurrency: { type: "string", default: "3" },
      out: { type: "string" },
      score: { type: "string" },
      "check-notes": { type: "boolean", default: false },
    },
  });
  const checklistFile = values.checklist ?? path.join(repoRoot, "eval/extraction", `${values.playbook}-${values.subject}.yaml`);
  const checklist = loadChecklist(checklistFile);

  if (values.score) {
    const records = fs
      .readFileSync(path.join(values.score, "runs.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as RunRecord);
    console.log(report(records, checklist));
    return;
  }

  if (!values.db) throw new Error("--db <copy of the PGlite directory> is required");
  const sectionIds = values.sections.split(",");
  const { label: subjectLabel, notes } = await loadNotes(values.db, values.subject, sectionIds);

  if (values["check-notes"]) {
    for (const s of sectionIds) {
      const list = checklist.sections[s];
      const stored = notes[s];
      if (!list || !stored) throw new Error(`No checklist or notes for ${s}`);
      const bad = checkNotes(list, stored.notes);
      console.log(`${s} (notes of ${stored.startedAt.toISOString()}): ${bad.length ? `NOT in the notes: ${bad.join(", ")}` : "every check matches the notes"}`);
    }
    return;
  }

  if (!values.out) throw new Error("--out <dir> is required");
  fs.mkdirSync(path.join(values.out, "streams"), { recursive: true });
  const runsFile = path.join(values.out, "runs.jsonl");
  const playbook = loadPlaybook(values.playbook);
  const system = values.system ? fs.readFileSync(values.system, "utf8") : undefined;
  const configs = values.configs.split(",").map((c) => {
    const [model = "", effort] = c.split(":");
    if (!model || !EFFORTS.includes(effort as Effort)) throw new Error(`Expected model:effort, got "${c}"`);
    return { model, effort: effort as Effort, name: c };
  });

  const jobs = configs.flatMap((config) =>
    sectionIds.flatMap((sectionId) => Array.from({ length: Number(values.runs) }, (_, i) => ({ config, sectionId, run: i + 1 }))),
  );
  const subject = { label: subjectLabel, wikidataId: values.subject, description: null, birthDate: null, occupations: [], nationalities: [] };
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const job = jobs[next++];
      const stored = job && notes[job.sectionId];
      if (!job || !stored) break;
      const section = playbook.sections.find((s) => s.id === job.sectionId) as ResearchSection;
      const req = extractionRequest(section, subject, stored.notes, stored.retrievedUrls);
      const label = values.label ? `${job.config.name} ${values.label}` : job.config.name;
      const started = Date.now();
      const record: RunRecord = { config: job.config.name, label, section: job.sectionId, run: job.run, model: job.config.model, numTurns: null, inputTokens: 0, outputTokens: 0, seconds: 0, facts: [] };
      try {
        // The raw stream-json of each call is kept: it shows the answers the CLI rejected.
        const stream = path.join(values.out!, "streams", `${label.replace(/[^\w.-]+/g, "_")}-${job.sectionId}-${job.run}.jsonl`);
        const run: typeof spawnRunner = async (...a) => {
          const out = await spawnRunner(...a);
          fs.writeFileSync(stream, out);
          return out;
        };
        const cli = await callClaudeCli({ model: job.config.model, effort: job.config.effort, system: system ?? req.system, user: req.user, schema: req.schema }, run);
        const u = cli.usage;
        Object.assign(record, {
          model: cli.model,
          numTurns: cli.numTurns ?? null,
          rejections: cli.rejections,
          inputTokens: u.inputTokens + u.cacheWriteTokens + u.cacheReadTokens,
          outputTokens: u.outputTokens,
          facts: (cli.structured as { facts?: ExtractedFact[] }).facts ?? [],
        });
      } catch (e) {
        record.error = (e as Error).message;
      }
      record.seconds = Math.round((Date.now() - started) / 1000);
      fs.appendFileSync(runsFile, `${JSON.stringify(record)}\n`);
      console.error(`${label} ${job.sectionId} #${job.run}: ${record.error ?? `${record.facts.length} items, ${record.numTurns} turn(s), ${record.seconds}s`}`);
    }
  };
  await Promise.all(Array.from({ length: Number(values.concurrency) }, worker));
  const records = fs.readFileSync(runsFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as RunRecord);
  console.log(report(records, checklist));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
