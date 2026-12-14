import { normalizeWebsite, parseDuckDuckGoResults, type DiscoveredBusiness } from "./project-bezos";

export type BusinessSearchProvider = "tavily" | "serper" | "duckduckgo";

export type BusinessSearchResult = {
  results: DiscoveredBusiness[];
  provider: BusinessSearchProvider;
  attemptedProviders: BusinessSearchProvider[];
};

function boundedLimit(value: number): number {
  return Math.min(50, Math.max(1, Math.floor(value)));
}

function resultFrom(title: unknown, rawUrl: unknown, snippet: unknown): DiscoveredBusiness | null {
  if (typeof rawUrl !== "string") return null;
  const website = normalizeWebsite(rawUrl);
  if (!website) return null;
  const name = typeof title === "string" ? title.replace(/<[^>]*>/g, " ").replace(/\\s+/g, " ").trim().slice(0, 200) : "";
  if (!name) return null;
  const description = typeof snippet === "string" ? snippet.replace(/<[^>]*>/g, " ").replace(/\\s+/g, " ").trim().slice(0, 1000) : "";
  return { name, website, snippet: description, sourceUrl: website };
}

function uniqueResults(items: Array<DiscoveredBusiness | null>, limit: number): DiscoveredBusiness[] {
  const byDomain = new Map<string, DiscoveredBusiness>();
  for (const item of items) {
    if (!item) continue;
    const domain = new URL(item.website).hostname.replace(/^www\\./, "").toLowerCase();
    if (!byDomain.has(domain)) byDomain.set(domain, item);
    if (byDomain.size >= limit) break;
  }
  return [...byDomain.values()];
}

type NetworkError = Error & { cause?: { code?: string; name?: string; message?: string } };

function describeNetworkError(error: unknown): string {
  if (!(error instanceof Error)) return "unknown network error";
  const cause = (error as NetworkError).cause;
  const code = cause && typeof cause.code === "string" ? cause.code : "";
  const causeName = cause && typeof cause.name === "string" ? cause.name : "";
  const detail = code || causeName;
  return [error.name, error.message, detail].filter(Boolean).join(" / ").slice(0, 240);
}

function isTransientNetworkError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const cause = (error as NetworkError).cause;
  const code = cause?.code || "";
  return error.name === "AbortError" ||
    error.name === "TimeoutError" ||
    error.name === "TypeError" ||
    ["UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "ECONNRESET", "ECONNREFUSED", "EAI_AGAIN", "ETIMEDOUT"].includes(code);
}

async function requestJson(url: string, init: RequestInit): Promise<Record<string, unknown>> {
  const maxAttempts = 2;
  let lastNetworkError = "unknown network error";

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let response: Response;
    try {
      // Keep each attempt bounded so a transient outbound connection failure
      // does not consume the whole serverless invocation.
      response = await fetch(url, { ...init, signal: AbortSignal.timeout(4_000) });
    } catch (error) {
      lastNetworkError = describeNetworkError(error);
      if (attempt < maxAttempts && isTransientNetworkError(error)) {
        await new Promise(resolve => setTimeout(resolve, 200));
        continue;
      }
      throw new Error("Search provider network request failed after " + attempt + " attempt(s): " + lastNetworkError);
    }

    if (!response.ok) {
      // Retry only transient HTTP failures. Authentication and request errors
      // (400/401/403) are configuration/actionable failures, not retry targets.
      if ((response.status === 408 || response.status === 429 || response.status >= 500) && attempt < maxAttempts) {
        await new Promise(resolve => setTimeout(resolve, 200));
        continue;
      }
      throw new Error("Search provider returned HTTP " + response.status + ".");
    }

    const type = response.headers.get("content-type") ?? "";
    if (!type.toLowerCase().includes("application/json")) {
      throw new Error("Search provider returned a non-JSON response.");
    }
    try {
      return await response.json() as Record<string, unknown>;
    } catch {
      throw new Error("Search provider returned invalid JSON.");
    }
  }

  throw new Error("Search provider network request failed: " + lastNetworkError);
}

async function searchTavily(query: string, limit: number): Promise<DiscoveredBusiness[]> {
  const key = process.env.TAVILY_API_KEY?.trim();
  if (!key) throw new Error("Tavily is not configured.");
  const payload = await requestJson("https://api.tavily.com/search", {
    method: "POST",
    headers: {
      "Authorization": "Bearer " + key,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      query,
      topic: "general",
      search_depth: "basic",
      max_results: limit,
      include_answer: false,
      include_raw_content: false
    })
  });
  const results = Array.isArray(payload.results) ? payload.results : [];
  return uniqueResults(results.slice(0, limit).map((item: any) => resultFrom(item?.title, item?.url, item?.content)), limit);
}

async function searchSerper(query: string, limit: number, countryCode: string): Promise<DiscoveredBusiness[]> {
  const key = process.env.SERPER_API_KEY?.trim();
  if (!key) throw new Error("Serper is not configured.");
  const payload = await requestJson("https://google.serper.dev/search", {
    method: "POST",
    headers: { "X-API-KEY": key, "Content-Type": "application/json" },
    body: JSON.stringify({
      q: query,
      gl: countryCode.trim().toLowerCase(),
      hl: "en",
      num: Math.min(10, limit)
    })
  });
  const organic = Array.isArray(payload.organic) ? payload.organic : [];
  return uniqueResults(organic.slice(0, limit).map((item: any) => resultFrom(item?.title, item?.link, item?.snippet)), limit);
}

async function searchDuckDuckGo(query: string, limit: number, countryCode: string): Promise<DiscoveredBusiness[]> {
  return parseDuckDuckGoResults(await (async () => {
    const url = new URL("https://html.duckduckgo.com/html/");
    url.searchParams.set("q", query);
    url.searchParams.set("kl", countryCode.trim().toLowerCase() + "-en");
    const response = await fetch(url, {
      headers: {
        Accept: "text/html,application/xhtml+xml",
        "User-Agent": "Mozilla/5.0 (compatible; OutreachAgentResearch/1.0)"
      },
      signal: AbortSignal.timeout(8_000)
    });
    if (!response.ok) throw new Error("DuckDuckGo returned HTTP " + response.status + ".");
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().includes("text/html")) throw new Error("DuckDuckGo returned an unexpected response.");
    return (await response.text()).slice(0, 1_500_000);
  })(), limit);
}

/**
 * Free-tier search cascade. Tavily is preferred for agent-oriented results,
 * Serper is optional, and DuckDuckGo remains the final keyless fallback.
 * Transient provider network/5xx failures receive one bounded retry.
 */
export async function searchBusinessesWithFallback(
  query: string,
  limit: number,
  countryCode: string
): Promise<BusinessSearchResult> {
  const normalizedQuery = query.trim();
  if (!normalizedQuery) throw new Error("A non-empty business search query is required.");
  const maxResults = boundedLimit(limit);
  const country = countryCode.trim().toLowerCase();
  if (!/^[a-z]{2}$/.test(country)) throw new Error("A valid two-letter country code is required for regional discovery.");

  const providers: Array<{
    name: BusinessSearchProvider;
    configured: boolean;
    search: () => Promise<DiscoveredBusiness[]>;
  }> = [
    { name: "tavily", configured: !!process.env.TAVILY_API_KEY?.trim(), search: () => searchTavily(normalizedQuery, maxResults) },
    { name: "serper", configured: !!process.env.SERPER_API_KEY?.trim(), search: () => searchSerper(normalizedQuery, maxResults, country) },
    { name: "duckduckgo", configured: true, search: () => searchDuckDuckGo(normalizedQuery, maxResults, country) }
  ];
  const attemptedProviders: BusinessSearchProvider[] = [];
  const failures: string[] = [];

  for (const provider of providers) {
    if (!provider.configured) continue;
    attemptedProviders.push(provider.name);
    try {
      const results = await provider.search();
      if (!results.length) throw new Error("Provider returned no parseable business results.");
      return {
        results: results.map(item => ({ ...item, provider: provider.name } as DiscoveredBusiness & { provider: BusinessSearchProvider })),
        provider: provider.name,
        attemptedProviders
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "unknown request failure";
      failures.push(provider.name + ": " + message);
    }
  }

  throw new Error("Business discovery failed across providers. " + failures.join(" | "));
}
