import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { z } from "zod";
import { EXTRACTION_FINGERPRINT, RESEARCH_FINGERPRINT, toolBudget, type RunConfig } from "./claude.ts";
import { GATHER_FINGERPRINT, LEAD_KINDS, NOTES_FINGERPRINT, searchTopicOf } from "./research.ts";
import { SourceTypeSchema, type SourceSelection } from "./sources.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
export const PLAYBOOKS_DIR = path.resolve(here, "../../../playbooks");

const JsonSchema: z.ZodType<Record<string, unknown>> = z.record(z.string(), z.unknown());

const WikidataSection = z.object({
  id: z.string(),
  title: z.string(),
  method: z.literal("wikidata"),
});

const ResearchSection = z.object({
  id: z.string(),
  title: z.string(),
  method: z.literal("research"),
  sensitive: z.boolean().default(false),
  ttl_days: z.number().int().positive(),
  /** Source types wanted from the registry (sources/*.yaml). */
  source_types: z.array(SourceTypeSchema).min(1),
  max_searches: z.number().int().positive().default(5),
  max_fetches: z.number().int().nonnegative().default(3),
  /**
   * What to search for, in a few lines: given to the query planner and the triage instead of
   * the instructions, so that rewording the instructions reuses the gathered corpus.
   */
  search_topic: z.string().optional(),
  /**
   * Give the planner the matters of these kinds named in the subject's Wikipedia articles
   * (research.ts, LEAD_KINDS) as leads, and keep part of the budget for older or less-known
   * matters. Wikipedia stays a lead, never a source.
   */
  matter_leads: z.array(z.enum(LEAD_KINDS)).optional(),
  /**
   * Id of a corpus group (playbook `corpus_groups`): the group's sections share one plan, one
   * corpus and one notes call; each section keeps its own instructions (a part of the shared
   * notes) and its own extraction. The section's own budgets then serve only
   * `--search-provider anthropic`, which researches each section on its own.
   */
  corpus_group: z.string().optional(),
  instructions: z.string(),
  item_schema: JsonSchema.optional(),
  emits_relations: z.boolean().default(false),
  relation_types: z.array(z.string()).optional(),
});

const Section = z.discriminatedUnion("method", [WikidataSection, ResearchSection]);

/**
 * Sections researched together (see ResearchSection.corpus_group): what to search for all of
 * them, from which sources, and the budgets of the whole group.
 */
const CorpusGroup = z.object({
  id: z.string(),
  title: z.string(),
  search_topic: z.string(),
  sensitive: z.boolean().default(false),
  source_types: z.array(SourceTypeSchema).min(1),
  max_searches: z.number().int().positive(),
  max_fetches: z.number().int().nonnegative(),
  matter_leads: z.array(z.enum(LEAD_KINDS)).optional(),
});

const Playbook = z
  .object({
    id: z.string(),
    version: z.number().int().positive(),
    entity_type: z.enum(["person", "band", "brand", "product"]),
    label: z.string(),
    scope: z.string(),
    style: z.string(),
    source_guidance: z.string().default(""),
    corpus_groups: z.array(CorpusGroup).default([]),
    sections: z.array(Section).min(1),
  })
  .superRefine((pb, ctx) => {
    const ids = new Set<string>();
    // Group ids name stored corpora like section ids do: they must not collide.
    for (const s of [...pb.sections, ...pb.corpus_groups]) {
      if (ids.has(s.id)) ctx.addIssue({ code: "custom", message: `Duplicate section or group id: ${s.id}` });
      ids.add(s.id);
    }
    for (const g of pb.corpus_groups) {
      if (!pb.sections.some((s) => s.method === "research" && s.corpus_group === g.id)) {
        ctx.addIssue({ code: "custom", message: `Corpus group ${g.id}: no section uses it` });
      }
    }
    for (const s of pb.sections) {
      if (s.method !== "research") continue;
      if (s.corpus_group) {
        if (!pb.corpus_groups.some((g) => g.id === s.corpus_group)) {
          ctx.addIssue({ code: "custom", message: `Section ${s.id}: unknown corpus_group ${s.corpus_group}` });
        }
        // The group decides what is searched: these would be silently ignored.
        if (s.search_topic || s.matter_leads) {
          ctx.addIssue({ code: "custom", message: `Section ${s.id}: search_topic and matter_leads belong to its corpus group` });
        }
      }
      if (!s.item_schema && !s.emits_relations) {
        ctx.addIssue({ code: "custom", message: `Section ${s.id}: needs item_schema or emits_relations` });
      }
      if (s.emits_relations && !s.relation_types?.length) {
        ctx.addIssue({ code: "custom", message: `Section ${s.id}: emits_relations requires relation_types` });
      }
    }
  });

export type Playbook = z.infer<typeof Playbook>;
export type PlaybookSection = Playbook["sections"][number];
export type ResearchSection = z.infer<typeof ResearchSection>;
export type CorpusGroup = z.infer<typeof CorpusGroup>;

/**
 * What one gathering serves: a section on its own, or the corpus group it belongs to.
 *   section  what is planned, searched and read, and how the notes are asked for: the section
 *            itself, or for a group a section built from it (id, title, topic, sources, budgets,
 *            leads of the group; instructions of every member, one part each; shortest ttl)
 *   members  the sections whose notes come from this gathering
 *   config   the run config, with per-section caps (--max-searches, --max-fetches) multiplied by
 *            the number of members for a group
 * With `--search-provider anthropic` every section stays on its own.
 */
export type GatherUnit = { section: ResearchSection; members: ResearchSection[]; config: RunConfig };

export function gatherUnit(playbook: Playbook, section: ResearchSection, config: RunConfig): GatherUnit {
  const group = config.searchProvider === "anthropic" || !section.corpus_group
    ? undefined
    : playbook.corpus_groups.find((g) => g.id === section.corpus_group);
  if (!group) return { section, members: [section], config };
  const members = playbook.sections.filter((s): s is ResearchSection => s.method === "research" && s.corpus_group === group.id);
  return {
    section: {
      id: group.id,
      title: group.title,
      method: "research",
      sensitive: group.sensitive,
      ttl_days: Math.min(...members.map((m) => m.ttl_days)),
      source_types: group.source_types,
      max_searches: group.max_searches,
      max_fetches: group.max_fetches,
      search_topic: group.search_topic,
      matter_leads: group.matter_leads,
      instructions: groupInstructions(members),
      emits_relations: false,
    },
    members,
    config: { ...config, maxSearches: config.maxSearches * members.length, maxFetches: config.maxFetches * members.length },
  };
}

/** The notes instructions of a group: one part per member, under a heading the extraction finds (notesPart). */
export function groupInstructions(members: ResearchSection[]): string {
  return (
    "Write one part per heading below, starting each with the heading exactly as given. A matter may " +
    "belong to several parts: give its full details in each part it belongs to, as each part is read on its own. " +
    "Write \"Nothing relevant.\" under a heading the documents do not cover.\n\n" +
    members.map((m) => `## ${m.title}\n${m.instructions.trim()}`).join("\n\n")
  );
}

export function loadPlaybook(id: string): Playbook {
  const file = path.join(PLAYBOOKS_DIR, `${id}.yaml`);
  const raw = parse(fs.readFileSync(file, "utf8"));
  const result = Playbook.safeParse(raw);
  if (!result.success) {
    throw new Error(`Invalid playbook ${file}:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

/** Stable JSON serialization (sorted keys) so hashes don't depend on key order. */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

const sha = (value: unknown) => createHash("sha256").update(stableStringify(value)).digest("hex").slice(0, 16);

/**
 * Cache keys of a research section, from the cheapest to rebuild to the most expensive:
 *
 *   gatherHash   what shapes the queries and which pages are read: section id, title,
 *                search topic (`search_topic`, else the instructions), the sources selected
 *                (source_types, sensitive, the subject's countries), the effective budgets,
 *                the search provider, the planner/triage model and the gathering code.
 *                Combined with the subject (pipeline.ts) it is the key of the stored corpus.
 *   notesHash    what shapes the notes written from a corpus: title, instructions, the
 *                playbook's scope and style, the research model and effort, the notes code.
 *                Combined with the corpus id it is the key of reusable notes.
 *   extractionHash  item_schema, relations, extraction model and code (notes → items).
 *
 * Not in any key: ttl_days (how long results stay valid, checked separately).
 */
export function gatherHash(
  playbook: Playbook,
  section: ResearchSection,
  config: RunConfig,
  sources: SourceSelection | null,
): string {
  return sha({
    playbook: playbook.id,
    section: section.id,
    title: section.title,
    topic: searchTopicOf(section),
    matterLeads: section.matter_leads ?? null,
    sources,
    budget: toolBudget(section, config),
    searchProvider: config.searchProvider,
    gatherModel: config.extractModel,
    pipeline: GATHER_FINGERPRINT,
  });
}

export function notesHash(playbook: Playbook, section: ResearchSection, config: RunConfig): string {
  return sha({
    title: section.title,
    instructions: section.instructions,
    scope: playbook.scope,
    style: playbook.style,
    researchModel: config.researchModel,
    researchEffort: config.researchEffort,
    pipeline: NOTES_FINGERPRINT,
  });
}

/**
 * Hash of everything that influences the research step of a section (what is searched and
 * read, and how the notes are written). With a search provider it combines the gather and notes
 * keys; with Claude's own web tools ("anthropic") the two cannot be separated.
 */
export function researchHash(
  playbook: Playbook,
  section: PlaybookSection,
  config: RunConfig,
  sources: SourceSelection | null,
): string {
  if (section.method === "research" && config.searchProvider !== "anthropic") {
    // A grouped section's research is its group's (sources must then be the group's too).
    const unit = gatherUnit(playbook, section, config);
    return sha([gatherHash(playbook, unit.section, unit.config, sources), notesHash(playbook, unit.section, unit.config)]);
  }
  const research = section.method === "research";
  // What only shapes the extracted items (schema, relations) does not change the research.
  const { item_schema: _schema, emits_relations: _emits, relation_types: _types, ttl_days: _ttl, corpus_group: _group, ...researchPart } =
    section as Record<string, unknown>;
  return sha({
    section: researchPart,
    style: playbook.style,
    sourceGuidance: playbook.source_guidance,
    sources,
    researchModel: config.researchModel,
    researchEffort: config.researchEffort,
    // Effective budgets (not the raw caps): raising a cap above a section's limit changes nothing.
    budget: research ? toolBudget(section, config) : null,
    searchProvider: config.searchProvider,
    pipeline: RESEARCH_FINGERPRINT,
  });
}

/** Key of a stored corpus: the gather hash and the subject as the planner sees it. */
export const corpusKey = (gather: string, subject: string) => sha({ gather, subject });

/** Key of reusable notes: the notes hash and the exact corpus they were written from. */
export const notesKey = (notes: string, corpusId: string) => sha({ notes, corpusId });

/** Hash of what influences the extraction of items from the notes: schema, model, extraction code. */
export function extractionHash(section: PlaybookSection, config: RunConfig): string {
  const research = section.method === "research";
  return sha({
    title: section.title,
    itemSchema: research ? section.item_schema ?? null : null,
    emitsRelations: research ? section.emits_relations : null,
    relationTypes: research ? section.relation_types ?? null : null,
    extractModel: config.extractModel,
    pipeline: EXTRACTION_FINGERPRINT,
  });
}

/**
 * Hash of everything that influences a section's output: its research and its extraction. A
 * change in either makes existing results for this section stale. The source selection
 * depends on the subject's countries, so editing sources/FR.yaml only affects French subjects.
 */
export function sectionHash(
  playbook: Playbook,
  section: PlaybookSection,
  config: RunConfig,
  sources: SourceSelection | null,
): string {
  return sha([researchHash(playbook, section, config, sources), extractionHash(section, config)]);
}
