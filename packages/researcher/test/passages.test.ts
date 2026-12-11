// Trimming of the documents given to the notes model (passages.ts). Pure functions: no network.
import assert from "node:assert/strict";
import { test } from "node:test";
import { LONG_PAGE_CHARS, OMITTED, SentenceDedup, mentions, normalizeText, relevantText, sentences, subjectNames, trimDocs } from "../src/passages.ts";
import type { Doc } from "../src/research.ts";

const person = { label: "Nicolas Sarkozy", aliases: ["Nicolas Sarközy de Nagy-Bocsa", "Sarko"], kind: "person" as const };

/** A distinct filler sentence of about 120 characters that names nobody. */
const filler = (i: number) => `Filler sentence number ${i} talks about the weather, the economy and the local football results of the week.`;
const fillers = (from: number, n: number) => Array.from({ length: n }, (_, k) => filler(from + k)).join(" ");

const doc = (index: number, over: Partial<Doc> = {}): Doc => ({
  index,
  url: `https://example.org/${index}`,
  title: `Title ${index}`,
  snippet: "",
  extraSnippets: [],
  publishedAt: null,
  siteName: null,
  tierLabel: "not in registry",
  refusal: null,
  fetch: null,
  ...over,
});
const fetched = (text: string) => ({ url: "https://example.org/x", status: "fetched" as const, reason: null, title: null, text });

test("normalizeText drops case, diacritics and punctuation", () => {
  assert.equal(normalizeText("  Sarközy-de Nagy-Bocsa, l'ancien  "), "sarkozy de nagy bocsa l ancien");
});

test("subjectNames: label, aliases, surname; band members and their surnames", () => {
  assert.deepEqual(subjectNames(person).sort(), ["nicolas sarkozy", "nicolas sarkozy de nagy bocsa", "sarko", "sarkozy"].sort());
  const band = subjectNames({ label: "Rammstein", kind: "band", members: ["Till Lindemann (from 1994)", "Flake"] });
  assert.deepEqual(band.sort(), ["flake", "lindemann", "rammstein", "till lindemann"].sort());
  // A one-word label has no separate surname, and names under 3 letters are ignored.
  assert.deepEqual(subjectNames({ label: "Madonna", aliases: ["M"] }), ["madonna"]);
});

test("mentions matches whole words only", () => {
  const names = subjectNames(person);
  assert.ok(mentions("L'ancien président Sarközy a fait appel.", names));
  assert.ok(!mentions("The sarkozysm debate.", names));
});

test("sentences splits on sentence ends followed by a capital or a digit", () => {
  assert.deepEqual(sentences("He appealed. The court ruled on 3 May. 2026 was busy! «Quote» here"), [
    "He appealed.",
    "The court ruled on 3 May.",
    "2026 was busy!",
    "«Quote» here",
  ]);
});

test("relevantText keeps short pages whole", () => {
  const text = `${fillers(0, 3)} Nothing about the subject.`;
  assert.ok(text.length < LONG_PAGE_CHARS);
  assert.equal(relevantText(text, subjectNames(person)), text);
});

test("relevantText keeps the lead, the passages naming the subject and their neighbours", () => {
  const key = "Nicolas Sarkozy was sentenced to one year in prison by the Paris court of appeal on 17 May 2023.";
  const text = [fillers(0, 10), fillers(10, 10), fillers(20, 10), key, fillers(30, 10), fillers(40, 10), fillers(50, 10), fillers(60, 10)].join(" ");
  assert.ok(text.length > LONG_PAGE_CHARS);
  const out = relevantText(text, subjectNames(person));
  assert.ok(out.length < text.length / 2, `trimmed to ${out.length} of ${text.length}`);
  assert.ok(out.startsWith(filler(0)), "the lead is kept");
  assert.ok(out.includes(key), "the passage naming the subject is kept");
  assert.ok(out.includes(OMITTED));
  // Neighbours: the sentences right before and after the key one are kept.
  assert.ok(out.includes(filler(29)) && out.includes(filler(30)));
  assert.ok(!out.includes(filler(70)), "far passages are dropped");
});

test("relevantText keeps a long page that never names the subject whole", () => {
  const text = fillers(0, 80);
  assert.ok(text.length > LONG_PAGE_CHARS);
  assert.equal(relevantText(text, subjectNames(person)), text);
});

test("SentenceDedup drops long sentences seen in an earlier document and records it", () => {
  const dedup = new SentenceDedup();
  const shared = "Nicolas Sarkozy was found guilty of criminal conspiracy by the Paris criminal court.";
  const repeats = new Set<number>();
  assert.equal(dedup.filter(`${shared} First outlet adds a detail.`, 1, repeats), `${shared} First outlet adds a detail.`);
  assert.equal(dedup.filter(`Short line. ${shared} Second outlet adds another detail.`, 2, repeats), `Short line. ${OMITTED} Second outlet adds another detail.`);
  assert.deepEqual([...repeats], [1]);
  // Same document: never a duplicate of itself. A text made only of repeats becomes empty.
  assert.equal(dedup.filter(shared, 1, new Set()), shared);
  assert.equal(dedup.filter(shared, 3, new Set()), "");
});

test("trimDocs: cross-document repeats, extra snippets already in the page, long pages trimmed", () => {
  const shared = "Nicolas Sarkozy was found guilty of criminal conspiracy by the Paris criminal court.";
  const key = "Sarkozy announced an appeal against the ruling of the Paris criminal court on 25 September.";
  const page = [fillers(0, 20), key, fillers(20, 40)].join(" ");
  const docs = [
    doc(1, { snippet: shared, extraSnippets: ["Only in document one, a long sentence about the conspiracy verdict."] }),
    doc(2, { snippet: `${shared} Two adds the sentence length of five years in prison.`, extraSnippets: [shared] }),
    doc(3, {
      snippet: "Appeal",
      extraSnippets: [`announced an appeal against the ruling of the Paris criminal court on 25 ...`, "A snippet found nowhere in the page text of document three."],
      fetch: fetched(page),
    }),
  ];
  const out = trimDocs(docs, person);
  assert.deepEqual(out[0]!.repeats, []);
  assert.equal(out[0]!.snippet, shared);
  assert.equal(out[1]!.snippet, `${OMITTED} Two adds the sentence length of five years in prison.`);
  assert.deepEqual(out[1]!.extraSnippets, [], "an extra snippet made only of repeats is dropped");
  assert.deepEqual(out[1]!.repeats, [1]);
  assert.deepEqual(out[2]!.extraSnippets, ["A snippet found nowhere in the page text of document three."]);
  assert.ok(out[2]!.fetch!.text!.includes(key));
  assert.ok(out[2]!.fetch!.text!.length < page.length / 2);
  // The input is not modified.
  assert.equal(docs[1]!.snippet.startsWith(shared), true);
  assert.equal(docs[2]!.fetch!.text, page);
});
