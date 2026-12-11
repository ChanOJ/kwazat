/**
 * Trims the documents given to the notes model, to spend fewer tokens without losing facts:
 *
 * - a long page read in full keeps only the passages that name the subject, with the passage
 *   before and after each one, and its lead; a page that never names the subject is kept whole
 *   (the name may be spelt differently);
 * - a sentence already given by an earlier document of the same section is dropped, and the
 *   document lists the documents it repeats, so the notes still see the cross-check;
 * - an extra snippet of a page read in full is dropped when the page text already contains it.
 *
 * Pure and deterministic: no I/O. Page text is whitespace-flattened by the fetcher, so passages
 * are runs of sentences, not HTML paragraphs.
 */
import type { SubjectContext } from "./claude.ts";
import type { Doc } from "./research.ts";

/** Pages up to this length are kept whole (a short article costs little and reads better whole). */
export const LONG_PAGE_CHARS = 6_000;
/** Target length of a passage (sentences are grouped until it is reached). */
const PASSAGE_CHARS = 600;
/** Passages kept on each side of a passage that names the subject. */
const CONTEXT_PASSAGES = 1;
/** Shorter sentences are never treated as duplicates ("He denied it.", datelines...). */
const MIN_DUPLICATE_CHARS = 60;
export const OMITTED = "[...]";

/** Lower case, no diacritics, punctuation as single spaces: "Sarközy-Bocsa" -> "sarkozy bocsa". */
export function normalizeText(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const surname = (name: string) => name.split(" ").at(-1) ?? "";

/**
 * Normalized names a passage about the subject is likely to use: label, aliases, surname, and
 * for a band the members' names and surnames.
 */
export function subjectNames(subject: Pick<SubjectContext, "label" | "aliases" | "kind" | "members">): string[] {
  const names = new Set<string>();
  const add = (raw: string) => {
    const n = normalizeText(raw);
    if (n.length >= 3) names.add(n);
  };
  const label = normalizeText(subject.label);
  add(label);
  for (const alias of subject.aliases ?? []) add(alias);
  if (subject.kind !== "band" && label.includes(" ")) add(surname(label));
  for (const member of subject.members ?? []) {
    // "Till Lindemann (from 1994)" -> "till lindemann", "lindemann"
    const name = normalizeText(member.replace(/\s*\(.*$/, ""));
    add(name);
    if (name.includes(" ")) add(surname(name));
  }
  return [...names];
}

export function mentions(text: string, names: string[]): boolean {
  const padded = ` ${normalizeText(text)} `;
  return names.some((n) => padded.includes(` ${n} `));
}

/** Splits flattened text into sentences (an abbreviation may split one: harmless here). */
export function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?…])\s+(?=["'«“(\[]?[\p{Lu}\p{N}])/u)
    .map((s) => s.trim())
    .filter(Boolean);
}

function passagesOf(text: string): string[] {
  const out: string[] = [];
  let current = "";
  for (const s of sentences(text)) {
    current = current ? `${current} ${s}` : s;
    if (current.length >= PASSAGE_CHARS) {
      out.push(current);
      current = "";
    }
  }
  if (current) out.push(current);
  return out;
}

/**
 * A long page cut down to its lead and the passages naming the subject (with their neighbours),
 * omissions marked with "[...]". Short pages, and pages that never name the subject, are kept whole.
 */
export function relevantText(text: string, names: string[]): string {
  if (text.length <= LONG_PAGE_CHARS || !names.length) return text;
  const passages = passagesOf(text);
  const hits = passages.map((p) => mentions(p, names));
  if (!hits.some(Boolean)) return text;
  const keep = passages.map(
    (_, i) => i === 0 || hits.slice(Math.max(0, i - CONTEXT_PASSAGES), i + CONTEXT_PASSAGES + 1).some(Boolean),
  );
  const out: string[] = [];
  keep.forEach((k, i) => {
    if (k) out.push(passages[i]!);
    else if (out.at(-1) !== OMITTED) out.push(OMITTED);
  });
  return out.join(" ");
}

/** Remembers sentences across the documents of one section and drops repeats. */
export class SentenceDedup {
  private seen = new Map<string, number>();

  /** The text without sentences an earlier document gave; their documents are added to `repeats`. */
  filter(text: string, docIndex: number, repeats: Set<number>): string {
    const kept: string[] = [];
    for (const s of sentences(text)) {
      const key = normalizeText(s);
      if (key.length >= MIN_DUPLICATE_CHARS) {
        const first = this.seen.get(key);
        if (first !== undefined && first !== docIndex) {
          repeats.add(first);
          if (kept.at(-1) !== OMITTED) kept.push(OMITTED);
          continue;
        }
        if (first === undefined) this.seen.set(key, docIndex);
      }
      kept.push(s);
    }
    // A text made only of repeats says nothing more than its `repeats` attribute.
    return kept.every((s) => s === OMITTED) ? "" : kept.join(" ");
  }
}

/** Pieces of a search snippet ("a ... b", truncated words at either end) all found in the page text. */
function containedIn(snippet: string, page: string): boolean {
  const pieces = snippet
    .split(/\s*(?:\.\.\.|…)\s*/)
    .map((p) => normalizeText(p).split(" ").slice(1, -1).join(" "))
    .filter((p) => p.length >= 20);
  return pieces.length > 0 && pieces.every((p) => page.includes(p));
}

/** The documents as the notes model gets them: see the header of this file. */
export function trimDocs(docs: Doc[], subject: Pick<SubjectContext, "label" | "aliases" | "kind" | "members">): Doc[] {
  const names = subjectNames(subject);
  const dedup = new SentenceDedup();
  return docs.map((d) => {
    const repeats = new Set<number>();
    const fullText = d.fetch?.status === "fetched" && d.fetch.text ? relevantText(d.fetch.text, names) : null;
    const pageKey = fullText ? normalizeText(d.fetch!.text!) : null;
    const text = fullText === null ? null : dedup.filter(fullText, d.index, repeats);
    const snippets = (list: string[]) =>
      list
        .filter((s) => !(pageKey && containedIn(s, pageKey)))
        .map((s) => dedup.filter(s, d.index, repeats))
        .filter(Boolean);
    return {
      ...d,
      snippet: dedup.filter(d.snippet, d.index, repeats),
      extraSnippets: snippets(d.extraSnippets),
      passages: d.passages ? snippets(d.passages) : d.passages,
      fetch: d.fetch && text !== null ? { ...d.fetch, text } : d.fetch,
      repeats: [...repeats].sort((a, b) => a - b),
    };
  });
}
