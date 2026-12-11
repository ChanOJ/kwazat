// Brave client: request handling, with fetch mocked (no network, no cost).
process.env.KWAZAT_BRAVE_MIN_INTERVAL_MS = "0";

import assert from "node:assert/strict";
import { mock, test } from "node:test";

const { braveGet } = await import("../src/search/brave.ts");

const countryError = JSON.stringify({
  type: "ErrorResponse",
  error: { status: 422, detail: "Unable to validate request parameter(s)", meta: { errors: [{ type: "enum", loc: ["query", "country"], input: "lt" }] } },
});

test("a country Brave does not support is dropped and the search retried", async () => {
  const urls: string[] = [];
  const fetchMock = mock.method(globalThis, "fetch", async (input: string | URL) => {
    urls.push(String(input));
    return urls.length === 1
      ? new Response(countryError, { status: 422 })
      : new Response(JSON.stringify({ web: { results: [] } }), { status: 200 });
  });
  try {
    const url = new URL("https://api.search.brave.com/res/v1/web/search?q=x&country=lt");
    assert.deepEqual(await braveGet(url, "key"), { web: { results: [] } });
    assert.equal(urls.length, 2);
    assert.ok(urls[0]!.includes("country=lt"));
    assert.ok(!urls[1]!.includes("country="));
  } finally {
    fetchMock.mock.restore();
  }
});

test("other 422 errors still fail", async () => {
  const other = JSON.stringify({ error: { status: 422, meta: { errors: [{ loc: ["query", "count"] }] } } });
  const fetchMock = mock.method(globalThis, "fetch", async () => new Response(other, { status: 422 }));
  try {
    const url = new URL("https://api.search.brave.com/res/v1/web/search?q=x&country=lt");
    await assert.rejects(braveGet(url, "key"), /Brave Search 422/);
    assert.equal(fetchMock.mock.callCount(), 1);
  } finally {
    fetchMock.mock.restore();
  }
});
