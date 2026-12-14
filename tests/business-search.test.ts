import test from "node:test";
import assert from "node:assert/strict";
import axios from "axios";
import { searchBusinessesWithFallback } from "../lib/server/business-search";

const originalAxiosRequest = axios.request;
const originalFetch = globalThis.fetch;

test("uses the Tavily Node SDK transport and maps company results", async () => {
  const oldTavily = process.env.TAVILY_API_KEY;
  const oldSerper = process.env.SERPER_API_KEY;
  process.env.TAVILY_API_KEY = "test-tavily-key";
  delete process.env.SERPER_API_KEY;
  const calls: unknown[] = [];
  axios.request = (async (config: any) => {
    calls.push(config);
    return {
      data: {
        results: [{
          title: "Example employer",
          url: "https://www.example.org/careers",
          content: "Official company and careers information."
        }],
        response_time: 0.2,
        images: [],
        request_id: "test-request"
      },
      status: 200,
      statusText: "OK",
      headers: {},
      config
    };
  }) as typeof axios.request;

  try {
    const result = await searchBusinessesWithFallback("health technology companies Nigeria", 10, "ng");
    assert.equal(result.provider, "tavily");
    assert.deepEqual(result.attemptedProviders, ["tavily"]);
    assert.equal(result.results.length, 1);
    assert.equal(result.results[0].name, "Example employer");
    assert.equal(calls.length, 1);
    assert.equal((calls[0] as any).url, "https://api.tavily.com/search");
    assert.equal((calls[0] as any).headers.Authorization, "Bearer test-tavily-key");
  } finally {
    axios.request = originalAxiosRequest;
    globalThis.fetch = originalFetch;
    if (oldTavily === undefined) delete process.env.TAVILY_API_KEY; else process.env.TAVILY_API_KEY = oldTavily;
    if (oldSerper === undefined) delete process.env.SERPER_API_KEY; else process.env.SERPER_API_KEY = oldSerper;
  }
});

test("does not fall back to DuckDuckGo scraping when no provider is configured", async () => {
  const oldTavily = process.env.TAVILY_API_KEY;
  const oldSerper = process.env.SERPER_API_KEY;
  delete process.env.TAVILY_API_KEY;
  delete process.env.SERPER_API_KEY;
  let fetchCalled = false;
  globalThis.fetch = (async () => {
    fetchCalled = true;
    throw new Error("DuckDuckGo must not be called");
  }) as typeof fetch;

  try {
    await assert.rejects(
      searchBusinessesWithFallback("manufacturers Nigeria", 5, "ng"),
      /No business search provider is configured/
    );
    assert.equal(fetchCalled, false);
  } finally {
    globalThis.fetch = originalFetch;
    axios.request = originalAxiosRequest;
    if (oldTavily === undefined) delete process.env.TAVILY_API_KEY; else process.env.TAVILY_API_KEY = oldTavily;
    if (oldSerper === undefined) delete process.env.SERPER_API_KEY; else process.env.SERPER_API_KEY = oldSerper;
  }
});
