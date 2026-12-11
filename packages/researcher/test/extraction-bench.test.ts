import assert from "node:assert/strict";
import { test } from "node:test";
import { checkNotes, normalize, scoreExtraction } from "../src/extraction-bench.ts";

const list = {
  split: "liby",
  checks: [
    { id: "fine", description: "", all: ["100[ ,.]?000"] },
    { id: "cassation", description: "", all: ["liby", "cassation"] },
    { id: "sante", description: "", all: ["la sante"] },
  ],
};
const fact = (statement: string, data: Record<string, unknown> = {}) => ({ statement, fact_date: null, data });

test("a check is covered when one item matches all its patterns", () => {
  const s = scoreExtraction(list, [
    fact("Convicted on appeal in the Libyan case and fined EUR 100,000."),
    fact("Appealed to the Court of Cassation."),
  ]);
  assert.deepEqual(s.covered, ["fine"]);
  assert.deepEqual(s.missing, ["cassation", "sante"]);
  assert.equal(s.items, 2);
  assert.equal(s.splitItems, 1);
});

test("structured data counts, accents are ignored", () => {
  const s = scoreExtraction(list, [fact("Libya case", { status: "pourvoi en cassation", note: "La Santé prison" })]);
  assert.deepEqual(s.covered, ["cassation", "sante"]);
  assert.equal(normalize("Guéant"), "gueant");
});

test("checkNotes lists the checks the notes do not support", () => {
  assert.deepEqual(checkNotes(list, "Libya: fine of €100 000, cassation appeal."), ["sante"]);
});
