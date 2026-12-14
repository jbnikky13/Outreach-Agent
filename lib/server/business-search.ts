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
  const name = typeof title === "string" ? title.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 200) : "";
  if (!name) return null;
  const description = typeof snippet === "string" ? snippet.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 1000) : "";
  return { name, website, snippet: description, sourceUrl: website };
}

function uniqueResults(items: Array<DiscoveredBusiness | null>, limit: number): DiscoveredBusiness[] {
  const byDomain = new Map<string, DiscoveredBusiness>();
  for (const item of items) {
    if (!item) continue;
    const domain = new URL(item.website).hostname.replace(/^www\./, "").toLowerCase();
    if (!byDomain.has(domain)) byDomain.set(domain, item);
    if (byDomain.size >= limit) break;
  }
  return [...byDomain.values()];
}

async function requestJson(url: string, init: RequestInit): Promise<Record<string, unknown>> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
  if (!response.ok) {
    // Never retry a provider indefinitely or upgrade to a paid tier. The next
    // configured free provider is attempted instead.
    throw new Error("Search provider returned HTTP " + response.status + ".");
  }
  const type = response.headers.get("content-type") ?? "";
  if (!type.toLowerCase().includes("application/json")) throw new Error("Search provider returned a non-JSON response.");
  return await response.json() as Record<string, unknown>;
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
      signal: AbortSignal.timeout(10_000)
    });
    if (!response.ok) throw new Error("DuckDuckGo returned HTTP " + response.status + ".");
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().includes("text/html")) throw new Error("DuckDuckGo returned an unexpected response.");
    return (await response.text()).slice(0, 1_500_000);
  })(), limit);
}

/**
 * Free-tier search cascade. Tavily is preferred for agent-oriented results,
 * Serper supplies Google organic results, and DuckDuckGo remains the final
 * keyless fallback. Only one provider is used per successful discovery run.
 */
export async function searchBusinessesWithFallback(
  query: string,
  limit: number,
  countryCode: string
): Promise<BusinessSearchResult> {
  const maxResults = boundedLimit(limit);
  const country = countryCode.trim().toLowerCase();
  if (!/^[a-z]{2}$/.test(country)) throw new Error("A valid two-letter country code is required for regional discovery.");

  const providers: Array<{
    name: BusinessSearchProvider;
    configured: boolean;
    search: () => Promise<DiscoveredBusiness[]>;
  }> = [
    { name: "tavily", configured: !!process.env.TAVILY_API_KEY?.trim(), search: () => searchTavily(query, maxResults) },
    { name: "serper", configured: !!process.env.SERPER_API_KEY?.trim(), search: () => searchSerper(query, maxResults, country) },
    { name: "duckduckgo", configured: true, search: () => searchDuckDuckGo(query, maxResults, country) }
  ];
  const attemptedProviders: BusinessSearchProvider[] = [];
  const failures: string[] = [];

  for (const provider of providers) {
    if (!provider.configured) continue;
    attemptedProviders.push(provider.name);
    try {
      const results = await provider.search();
      if (!results.length) throw new Error("No parseable results.");
      return {
        results: results.map(item => ({ ...item, provider: provider.name } as DiscoveredBusiness & { provider: BusinessSearchProvider })),
        provider: provider.name,
        attemptedProviders
      };
    } catch (error) {
      failures.push(provider.name + ": " + (error instanceof Error ? error.message : "request failed"));
    }
  }

  throw new Error("All configured business search providers failed. " + failures.join(" "));
}
