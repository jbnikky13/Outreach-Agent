import test from "node:test";
import assert from "node:assert/strict";
import { searchBusinessesWithFallback } from "../lib/server/business-search";

const originalFetch = globalThis.fetch;

test("falls back from a blocked Tavily endpoint to Serper Google results", async () => {
  const oldTavily = process.env.TAVILY_API_KEY;
  const oldSerper = process.env.SERPER_API_KEY;
  process.env.TAVILY_API_KEY = "test-tavily-key";
  process.env.SERPER_API_KEY = "test-serper-key";
  const calls: Array<{ url: string; headers: Headers }> = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, headers: new Headers(init?.headers) });
    if (url.includes("api.tavily.com")) return new Response("blocked", { status: 403 });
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
    assert.ok(calls[1].headers.get("X-API-KEY") === "test-serper-key");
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
    assert.match(String(input), /html\.duckduckgo\.com/);
    return new Response("<html><body>blocked</body></html>", {
      status: 403,
      headers: { "content-type": "text/html" }
    });
  }) as typeof fetch;

  try {
    await assert.rejects(
      searchBusinessesWithFallback("manufacturers Nigeria", 5, "ng"),
      /All configured business search providers failed/
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (oldTavily === undefined) delete process.env.TAVILY_API_KEY; else process.env.TAVILY_API_KEY = oldTavily;
    if (oldSerper === undefined) delete process.env.SERPER_API_KEY; else process.env.SERPER_API_KEY = oldSerper;
  }
});
