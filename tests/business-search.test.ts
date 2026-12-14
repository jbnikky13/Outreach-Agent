import test from "node:test";
import assert from "node:assert/strict";
import { searchBusinessesWithFallback } from "../lib/server/business-search";

const originalFetch = globalThis.fetch;

test("uses Tavily Bearer authentication and falls back to Serper after a non-retryable Tavily response", async () => {
  const oldTavily = process.env.TAVILY_API_KEY;
  const oldSerper = process.env.SERPER_API_KEY;
  process.env.TAVILY_API_KEY = "test-tavily-key";
  process.env.SERPER_API_KEY = "test-serper-key";
  const calls: Array<{ url: string; headers: Headers }> = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, headers: new Headers(init?.headers) });
    if (url.includes("api.tavily.com")) return new Response("forbidden", { status: 403 });
    if (url.includes("google.serper.dev")) return new Response(JSON.stringify({
      organic: [{
        title: "Example employer",
        link: "https://www.example.org/careers",
        snippet: "Official careers and company information."
      }]
    }), { status: 200, headers: { "content-type": "application/json" } });
    throw new Error("Unexpected provider request: " + url);
  }) as typeof fetch;

  try {
    const result = await searchBusinessesWithFallback("health technology companies Nigeria", 10, "ng");
    assert.equal(result.provider, "serper");
    assert.deepEqual(result.attemptedProviders, ["tavily", "serper"]);
    assert.equal(result.results.length, 1);
    assert.equal(result.results[0].name, "Example employer");
    assert.equal(calls[0].headers.get("Authorization"), "Bearer test-tavily-key");
    assert.equal(calls[0].headers.has("Content-Type"), true);
    assert.equal(calls[1].headers.get("X-API-KEY"), "test-serper-key");
  } finally {
    globalThis.fetch = originalFetch;
    if (oldTavily === undefined) delete process.env.TAVILY_API_KEY; else process.env.TAVILY_API_KEY = oldTavily;
    if (oldSerper === undefined) delete process.env.SERPER_API_KEY; else process.env.SERPER_API_KEY = oldSerper;
  }
});

test("retries a transient Tavily network failure once before succeeding", async () => {
  const oldTavily = process.env.TAVILY_API_KEY;
  const oldSerper = process.env.SERPER_API_KEY;
  process.env.TAVILY_API_KEY = "test-tavily-key";
  delete process.env.SERPER_API_KEY;
  let tavilyCalls = 0;

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    assert.match(String(input), /api\\.tavily\\.com\\/search/);
    tavilyCalls += 1;
    if (tavilyCalls === 1) throw new TypeError("fetch failed");
    return new Response(JSON.stringify({
      results: [{
        title: "Example Nigerian company",
        url: "https://example.ng/",
        content: "Company profile and official website."
      }]
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;

  try {
    const result = await searchBusinessesWithFallback("technology companies Nigeria", 5, "ng");
    assert.equal(tavilyCalls, 2);
    assert.equal(result.provider, "tavily");
    assert.deepEqual(result.attemptedProviders, ["tavily"]);
    assert.equal(result.results[0].name, "Example Nigerian company");
  } finally {
    globalThis.fetch = originalFetch;
    if (oldTavily === undefined) delete process.env.TAVILY_API_KEY; else process.env.TAVILY_API_KEY = oldTavily;
    if (oldSerper === undefined) delete process.env.SERPER_API_KEY; else process.env.SERPER_API_KEY = oldSerper;
  }
});

test("rejects an empty search query before contacting providers", async () => {
  const oldTavily = process.env.TAVILY_API_KEY;
  const oldSerper = process.env.SERPER_API_KEY;
  process.env.TAVILY_API_KEY = "test-tavily-key";
  delete process.env.SERPER_API_KEY;
  globalThis.fetch = (async () => {
    throw new Error("No provider should be contacted.");
  }) as typeof fetch;

  try {
    await assert.rejects(
      searchBusinessesWithFallback("   ", 5, "ng"),
      /non-empty business search query/
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (oldTavily === undefined) delete process.env.TAVILY_API_KEY; else process.env.TAVILY_API_KEY = oldTavily;
    if (oldSerper === undefined) delete process.env.SERPER_API_KEY; else process.env.SERPER_API_KEY = oldSerper;
  }
});

test("uses DuckDuckGo when no paid-provider credentials are configured", async () => {
  const oldTavily = process.env.TAVILY_API_KEY;
  const oldSerper = process.env.SERPER_API_KEY;
  delete process.env.TAVILY_API_KEY;
  delete process.env.SERPER_API_KEY;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    assert.match(String(input), /html\\.duckduckgo\\.com/);
    return new Response("<html><body>blocked</body></html>", {
      status: 403,
      headers: { "content-type": "text/html" }
    });
  }) as typeof fetch;

  try {
    await assert.rejects(
      searchBusinessesWithFallback("manufacturers Nigeria", 5, "ng"),
      /Business discovery failed across providers.*duckduckgo: DuckDuckGo returned HTTP 403/
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (oldTavily === undefined) delete process.env.TAVILY_API_KEY; else process.env.TAVILY_API_KEY = oldTavily;
    if (oldSerper === undefined) delete process.env.SERPER_API_KEY; else process.env.SERPER_API_KEY = oldSerper;
  }
});
