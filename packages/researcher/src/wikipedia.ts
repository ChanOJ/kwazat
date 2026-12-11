/**
 * Wikipedia as a source of leads, never of facts: the sections of a subject's French and English
 * articles about legal matters and controversies, and the introductions of the "Affaire X"
 * articles they link to. The research planner turns them into targeted queries; the notes and
 * the sheet only ever cite the pages found by the search (Wikipedia stays excluded, see
 * sources/international.yaml).
 *
 * Read through the MediaWiki API with the KwazatBot user agent and the shared Wikimedia throttle
 * (wikidata.ts). Free, no key.
 */
import { parseHTML } from "linkedom";
import { getWikipediaTitles, wikimediaCall } from "./wikidata.ts";

export type WikiLang = "fr" | "en";

/** Section headings that hold legal matters or controversies, per language. */
const MATTER_HEADING: Record<WikiLang, RegExp> = {
  fr: /^affaire|judiciaire|d[ée]m[êe]l[ée]s|\bproc[eè]s\b|condamn|plainte|poursuite|enqu[eê]te|controvers|pol[ée]mique|critique|scandale|mises? en cause|accusation|sanction|diffamation/i,
  en: /legal|controvers|lawsuit|litigation|investigation|conviction|trial|allegation|accusation|scandal|criminal|court|\baffair\b|sanction|defamation|criticism|misconduct/i,
};

/** Linked articles about a single matter ("Affaire Bygmalion", "Bygmalion scandal"). */
const MATTER_ARTICLE: Record<WikiLang, RegExp> = {
  fr: /^(affaire|\bproc[eè]s\b|scandale)\b/i,
  en: /\b(affair|scandal|case|trial|controversy|lawsuit|investigation)\b/i,
};

/** Bounds: enough for the richest articles (Sarkozy, Le Pen), small enough for one prompt. */
const MAX_SECTION_CHARS = 30_000;
const MAX_LINKED_ARTICLES = 8;
const MAX_INTRO_CHARS = 1_500;

export type WikiSection = { index: string; line: string; toclevel: number };

/**
 * The sections to read: top-level (or second-level) sections whose heading names legal matters
 * or controversies. A selected section includes its subsections, so these are not listed again.
 */
export function selectMatterSections(sections: WikiSection[], lang: WikiLang): WikiSection[] {
  const picked: WikiSection[] = [];
  let parentPicked = false;
  for (const s of sections) {
    if (s.toclevel === 1) parentPicked = false;
    if (s.toclevel > 2 || (s.toclevel === 2 && parentPicked)) continue;
    if (!MATTER_HEADING[lang].test(stripTags(s.line))) continue;
    picked.push(s);
    if (s.toclevel === 1) parentPicked = true;
  }
  return picked;
}

export function isMatterArticle(title: string, lang: WikiLang): boolean {
  return MATTER_ARTICLE[lang].test(title);
}

/** Plain text of a section heading (headings may hold markup such as <i> or <span>). */
const stripTags = (html: string) => (parseHTML(`<!doctype html><html><body>${html}</body></html>`).document.body.textContent ?? "").trim();

/** Readable text of a parsed section: headings, paragraphs and list items, without references. */
export function htmlToText(html: string): string {
  const { document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);
  for (const el of document.querySelectorAll(
    "style, script, table, figure, .toc, .mw-editsection, sup.reference, .reference, .references, .mw-references-wrap, .navbox, .thumb, .infobox, .bandeau-container, .noprint, .mw-empty-elt",
  )) {
    el.remove();
  }
  const lines: string[] = [];
  for (const el of document.querySelectorAll("h2, h3, h4, h5, p, li, dd")) {
    // A list item inside another one is read with its parent.
    if ((el.tagName === "LI" || el.tagName === "DD") && el.parentElement?.closest("li, dd")) continue;
    const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
    if (!text) continue;
    lines.push(/^H\d$/.test(el.tagName) ? `## ${text}` : text);
  }
  return lines.join("\n");
}

export type WikiExcerpt = {
  lang: WikiLang;
  title: string;
  /** Text of the matter sections, then the introductions of the linked matter articles. */
  text: string;
};

/** The MediaWiki calls this module makes, injectable for tests. */
export type WikiApi = (lang: WikiLang, params: Record<string, string>) => Promise<any>;

export const wikipediaApi: WikiApi = (lang, params) =>
  wikimediaCall(`https://${lang}.wikipedia.org/w/api.php`, { formatversion: "2", ...params });

/** Matter sections of one article, and the introductions of the matter articles they link to. */
export async function matterExcerpt(api: WikiApi, lang: WikiLang, title: string): Promise<WikiExcerpt | null> {
  const outline = await api(lang, { action: "parse", page: title, prop: "sections", redirects: "1" });
  const sections = selectMatterSections((outline.parse?.sections ?? []) as WikiSection[], lang);
  if (!sections.length) return null;
  const parts: string[] = [];
  const linked = new Set<string>();
  let size = 0;
  for (const s of sections) {
    if (size >= MAX_SECTION_CHARS) break;
    const parsed = await api(lang, {
      action: "parse",
      page: title,
      section: s.index,
      prop: "text|links",
      redirects: "1",
      disableeditsection: "1",
      disablelimitreport: "1",
    });
    const text = htmlToText(parsed.parse?.text ?? "").slice(0, MAX_SECTION_CHARS - size);
    size += text.length;
    parts.push(text);
    for (const l of (parsed.parse?.links ?? []) as { ns: number; title: string; exists?: boolean }[]) {
      if (l.ns === 0 && l.exists !== false && l.title !== title && isMatterArticle(l.title, lang)) linked.add(l.title);
    }
  }
  const titles = [...linked].slice(0, MAX_LINKED_ARTICLES);
  if (titles.length) {
    const intros = await api(lang, {
      action: "query",
      prop: "extracts",
      exintro: "1",
      explaintext: "1",
      exlimit: String(titles.length),
      titles: titles.join("|"),
      redirects: "1",
    });
    for (const page of (intros.query?.pages ?? []) as { title: string; extract?: string }[]) {
      if (page.extract?.trim()) parts.push(`## Linked article: ${page.title}\n${page.extract.trim().slice(0, MAX_INTRO_CHARS)}`);
    }
  }
  return { lang, title, text: parts.join("\n\n") };
}

/**
 * Matter excerpts of the subject's French and English articles. Errors (network, missing page)
 * leave that language out: leads help the planner, they never block the research.
 */
export async function wikipediaExcerpts(
  wikidataId: string,
  opts: { api?: WikiApi; titles?: (id: string) => Promise<Record<WikiLang, string | null>>; log?: (line: string) => void } = {},
): Promise<WikiExcerpt[]> {
  const api = opts.api ?? wikipediaApi;
  const log = opts.log ?? (() => {});
  let titles: Record<WikiLang, string | null>;
  try {
    titles = await (opts.titles ?? getWikipediaTitles)(wikidataId);
  } catch (e) {
    log(`Wikipedia leads skipped: ${(e as Error).message}`);
    return [];
  }
  const out: WikiExcerpt[] = [];
  for (const lang of ["fr", "en"] as const) {
    const title = titles[lang];
    if (!title) continue;
    try {
      const excerpt = await matterExcerpt(api, lang, title);
      if (excerpt?.text) out.push(excerpt);
    } catch (e) {
      log(`Wikipedia (${lang}) leads skipped: ${(e as Error).message}`);
    }
  }
  return out;
}
