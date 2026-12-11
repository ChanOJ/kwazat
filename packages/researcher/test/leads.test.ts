// Wikipedia leads for the planner. Offline and free: the MediaWiki API and the Anthropic client
// are mocked.
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { client, resolveConfig, type SubjectContext } from "../src/claude.ts";
import { gatherUnit, loadPlaybook, type ResearchSection } from "../src/playbook.ts";
import { clearLeadsCache, planSection } from "../src/research.ts";
import { loadRegistry, selectSources } from "../src/sources.ts";
import { htmlToText, matterExcerpt, selectMatterSections, wikipediaExcerpts, type WikiApi, type WikiExcerpt } from "../src/wikipedia.ts";

const config = { ...resolveConfig({ maxSearches: "12" }), searchProvider: "brave" as const };
const registry = loadRegistry(undefined, { generatedAt: "", sources: [], countries: {} });
const playbook = loadPlaybook("person");
const sectionOf = (id: string) => playbook.sections.find((s): s is ResearchSection => s.id === id && s.method === "research")!;
/** A leads section of its own (not in a corpus group), with the given lead kinds and budget. */
const leadsSection = (id: string, kinds: ResearchSection["matter_leads"], maxSearches: number): ResearchSection => ({
  ...sectionOf("controversies"),
  id,
  matter_leads: kinds,
  max_searches: maxSearches,
});
const ongoing = leadsSection("ongoing", ["criminal_case", "complaint", "conviction"], 8);
const convictions = leadsSection("convictions", ["conviction"], 8);
const civil = leadsSection("civil", ["civil", "regulatory", "accusation", "controversy"], 6);
const sources = selectSources(registry, { countryCodes: ["FR"], types: ["newspaper"], sensitive: false, mode: "preferred", skipUnreachable: false });
const subject: SubjectContext = {
  label: "Jane Doe",
  wikidataId: "Q1",
  description: "French politician",
  birthDate: "1960",
  occupations: [],
  nationalities: ["France"],
};

test("only the sections about legal matters and controversies are read, subsections with their parent", () => {
  const sections = [
    { index: "1", line: "Carrière professionnelle", toclevel: 1 },
    { index: "2", line: "Avocat d'affaires", toclevel: 2 },
    { index: "3", line: "Sixième République et processus constituant", toclevel: 1 },
    { index: "4", line: "Politique intérieure", toclevel: 1 },
    { index: "5", line: "Justice", toclevel: 3 },
    { index: "6", line: "Polémiques", toclevel: 1 },
    { index: "7", line: "Accusations de racisme", toclevel: 2 },
    { index: "8", line: "Prises de position", toclevel: 1 },
    { index: "9", line: "Affaire Jeanne", toclevel: 2 },
    { index: "10", line: "Mises en cause judiciaires, procès et condamnations", toclevel: 1 },
  ];
  assert.deepEqual(selectMatterSections(sections, "fr").map((s) => s.index), ["6", "9", "10"]);
  assert.deepEqual(
    selectMatterSections([{ index: "1", line: "International affairs", toclevel: 1 }, { index: "2", line: "Legal issues", toclevel: 1 }], "en").map((s) => s.index),
    ["2"],
  );
});

test("section HTML becomes text without references, edit links or tables", () => {
  const html =
    '<div><h3>Affaire Reso<span class="mw-editsection">[modifier]</span></h3><p>Enquête du PNF en 2020<sup class="reference">[12]</sup>.</p>' +
    "<table><tr><td>infobox</td></tr></table><ul><li>Plainte de X<ul><li>détail</li></ul></li></ul></div>";
  assert.equal(htmlToText(html), "## Affaire Reso\nEnquête du PNF en 2020.\nPlainte de Xdétail");
});

/** A mocked MediaWiki API: the outline, two sections, and the intro of one linked article. */
function fakeApi(): { api: WikiApi; calls: Record<string, string>[] } {
  const calls: Record<string, string>[] = [];
  const api: WikiApi = async (_lang, params) => {
    calls.push(params);
    if (params.action === "parse" && params.prop === "sections") {
      return { parse: { sections: [{ index: "1", line: "Biographie", toclevel: 1 }, { index: "2", line: "Affaires judiciaires", toclevel: 1 }] } };
    }
    if (params.action === "parse") {
      return {
        parse: {
          text: "<h2>Affaires judiciaires</h2><p>Affaire Reso-Garantia : enquête préliminaire en 2020.</p>",
          links: [
            { ns: 0, title: "Affaire Reso-Garantia", exists: true },
            { ns: 0, title: "Parquet national financier", exists: true },
            { ns: 14, title: "Affaire classée", exists: true },
          ],
        },
      };
    }
    return { query: { pages: [{ title: "Affaire Reso-Garantia", extract: "L'affaire Reso-Garantia est une enquête du PNF." }] } };
  };
  return { api, calls };
}

test("an article's matter sections and the intros of the matter articles they link to", async () => {
  const { api, calls } = fakeApi();
  const excerpt = await matterExcerpt(api, "fr", "Jane Doe");
  assert.ok(excerpt);
  assert.match(excerpt.text, /enquête préliminaire en 2020/);
  assert.match(excerpt.text, /## Linked article: Affaire Reso-Garantia\nL'affaire Reso-Garantia est une enquête du PNF\./);
  assert.equal(calls.filter((c) => c.section).length, 1, "only the legal section is read");
  assert.equal(calls.at(-1)!.titles, "Affaire Reso-Garantia", "only matter articles are followed");
});

test("Wikipedia errors leave the leads out instead of failing the research", async () => {
  const logs: string[] = [];
  const failing: WikiApi = async () => {
    throw new Error("HTTP 503");
  };
  const out = await wikipediaExcerpts("Q1", { api: failing, titles: async () => ({ fr: "Jane Doe", en: null }), log: (l) => logs.push(l) });
  assert.deepEqual(out, []);
  assert.match(logs[0]!, /Wikipedia \(fr\) leads skipped: HTTP 503/);
  assert.deepEqual(await wikipediaExcerpts("Q1", { titles: async () => ({ fr: null, en: null }) }), []);
});

/** Mocked Anthropic calls, told apart by their system prompt. */
function mockClaude() {
  const prompts = { leads: [] as string[], plan: [] as string[] };
  const reply = (text: string) => ({
    id: "msg",
    type: "message",
    role: "assistant",
    model: "claude-haiku-5-5",
    stop_reason: "end_turn",
    content: [{ type: "text", text }],
    usage: { input_tokens: 1000, output_tokens: 100 },
  });
  const m = mock.method(client.beta.messages, "create", async (params: { system: string; messages: { content: string }[] }) => {
    const user = params.messages[0]!.content;
    if (params.system.startsWith("You read excerpts of Wikipedia")) {
      prompts.leads.push(user);
      return reply(
        JSON.stringify({
          matters: [
            { name: "Affaire Reso-Garantia", year: "2020", kind: "criminal_case", note: "PNF preliminary investigation" },
            { name: "Affaire Bismuth", year: "2014", kind: "conviction", note: "final 2024" },
            { name: "Remarks on X", year: null, kind: "controversy", note: "criticised" },
          ],
        }),
      );
    }
    prompts.plan.push(user);
    return reply(JSON.stringify({ queries: [{ q: "jane doe reso-garantia pnf", lang: "fr", country: "FR" }] }));
  });
  return { prompts, restore: () => m.mock.restore() };
}

test("the planner of a leads section gets the Wikipedia matters, read once per subject", async () => {
  clearLeadsCache();
  const { prompts, restore } = mockClaude();
  const excerpts: WikiExcerpt[] = [{ lang: "fr", title: "Jane Doe", text: "## Affaires judiciaires\nAffaire Reso-Garantia (2020)." }];
  let reads = 0;
  const deps = { log: () => {}, wikipediaExcerpts: async () => (reads++, excerpts) };
  try {
    const first = await planSection(ongoing, subject, config, sources, deps);
    const second = await planSection(convictions, subject, config, sources, deps);
    assert.equal(reads, 1, "Wikipedia read once for both sections");
    assert.equal(prompts.leads.length, 1, "leads extracted once");
    assert.match(prompts.leads[0]!, /<excerpt wikipedia="fr" article="Jane Doe">/);
    assert.ok(first.stages.leads && !second.stages.leads, "the leads' usage is counted once");
    // Each section gets the kinds of leads it covers.
    assert.deepEqual(first.leads!.map((l) => l.name), ["Affaire Reso-Garantia", "Affaire Bismuth"], "in the section's kind order");
    assert.deepEqual(second.leads!.map((l) => l.name), ["Affaire Bismuth"]);
    assert.equal(first.allLeads!.length, 3);
    assert.match(prompts.plan[0]!, /one query each, until 7 queries are written/);
    assert.match(prompts.plan[0]!, /- Affaire Reso-Garantia \(2020\), criminal_case: PNF preliminary investigation\n- Affaire Bismuth/);
    assert.doesNotMatch(prompts.plan[1]!, /Reso-Garantia|Remarks on X/);
    for (const plan of prompts.plan) assert.match(plan, /never sources/);
    // One older-matters query per kind, each in one section only.
    assert.match(prompts.plan[0]!, /Keep the last query for older or less-known matters, without a year: complaints filed against the subject\./);
    assert.match(prompts.plan[1]!, /Keep the last query for older or less-known matters, without a year: older or minor convictions/);

    // A section without leads plans as before; a subject without Wikidata id reads nothing.
    await planSection(sectionOf("political_affiliation"), subject, config, sources, deps);
    assert.doesNotMatch(prompts.plan.at(-1)!, /Leads:|older or less-known/);
    const none = await planSection(civil, { ...subject, wikidataId: null }, config, sources, deps);
    assert.deepEqual(none.leads, []);
    assert.equal(reads, 1);
    assert.match(prompts.plan.at(-1)!, /Keep the last 2 queries .*\(1\) civil suits .*\(2\) sanctions or findings of regulators/, "the older-matters queries stay without leads");
    assert.doesNotMatch(prompts.plan.at(-1)!, /Leads:/);
  } finally {
    restore();
    clearLeadsCache();
  }
});

test("the leads list stops a few leads past the queries left for them", async () => {
  clearLeadsCache();
  const { prompts, restore } = mockClaude();
  const many = Array.from({ length: 20 }, (_, i) => ({ name: `Matter ${i + 1}`, year: null, kind: "civil", note: "suit" }));
  const m = mock.method(client.beta.messages, "create", async (params: { system: string; messages: { content: string }[] }) => {
    const text = params.system.startsWith("You read excerpts")
      ? JSON.stringify({ matters: many })
      : (prompts.plan.push(params.messages[0]!.content), JSON.stringify({ queries: [] }));
    return { id: "m", type: "message", role: "assistant", model: "m", stop_reason: "end_turn", content: [{ type: "text", text }], usage: { input_tokens: 1, output_tokens: 1 } };
  });
  try {
    const deps = { log: () => {}, wikipediaExcerpts: async () => [{ lang: "fr" as const, title: "Jane Doe", text: "x" }] };
    const out = await planSection(civil, subject, config, sources, deps);
    assert.equal(out.leads!.length, 20);
    // Budget 6, 2 older-matters queries: 4 queries for leads, 3 spare leads shown.
    assert.match(prompts.plan[0]!, /- Matter 7, civil/);
    assert.doesNotMatch(prompts.plan[0]!, /Matter 8\b/);
  } finally {
    m.mock.restore();
    restore();
    clearLeadsCache();
  }
});

test("a corpus group plans once with the group's leads, budget and older-matters queries", async () => {
  clearLeadsCache();
  const { prompts, restore } = mockClaude();
  const deps = { log: () => {}, wikipediaExcerpts: async () => [{ lang: "fr" as const, title: "Jane Doe", text: "x" }] };
  try {
    const unit = gatherUnit(playbook, sectionOf("convictions"), config);
    assert.equal(unit.section.id, "legal");
    assert.deepEqual(unit.members.map((m) => m.id), ["convictions", "ongoing_cases", "investigative_revelations", "civil_regulatory"]);
    assert.equal(gatherUnit(playbook, sectionOf("civil_regulatory"), config).section.id, "legal", "every member maps to the group");
    const out = await planSection(unit.section, subject, unit.config, sources, deps);
    // Group budget 20 (per-section cap 12 x 4 members does not bind), 4 older-matters queries.
    assert.match(prompts.plan[0]!, /Write exactly 20 distinct queries/);
    assert.match(prompts.plan[0]!, /Keep the last 4 queries .*\(1\) older or minor convictions.*\(2\) complaints.*\(3\) civil suits.*\(4\) sanctions or findings/);
    assert.deepEqual(out.leads!.map((l) => l.name), ["Affaire Bismuth", "Affaire Reso-Garantia"], "group kinds, controversy left out");
    // The notes are asked for one part per member, under the members' titles.
    for (const m of unit.members) assert.ok(unit.section.instructions.includes(`## ${m.title}\n`));
    // With Claude's own web tools every section stays on its own.
    const anthropic = gatherUnit(playbook, sectionOf("convictions"), { ...config, searchProvider: "anthropic" });
    assert.equal(anthropic.section.id, "convictions");
  } finally {
    restore();
    clearLeadsCache();
  }
});
