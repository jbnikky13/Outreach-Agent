import { tavily } from "@tavily/core";
import { normalizeWebsite, type DiscoveredBusiness } from "./project-bezos";

export type BusinessSearchProvider = "tavily" | "serper";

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

function safeErrorMessage(error: unknown): string {
  if (!(error instanceof Error)) return "Unknown provider error.";
  // Axios-based SDK errors can expose the underlying socket/DNS code in the message.
  // Never serialize request config or headers because they may contain credentials.
  const message = error.message.replace(/Bearer\\s+\\S+/gi, "Bearer [redacted]").slice(0, 400);
  const cause = (error as Error & { cause?: unknown }).cause;
  if (cause instanceof Error && cause.message && !message.includes(cause.message)) {
    return (message + " (" + cause.message.slice(0, 160) + ")").slice(0, 500);
  }
  return message;
}

async function requestJson(url: string, init: RequestInit): Promise<Record<string, unknown>> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error("Search provider returned HTTP " + response.status + ".");
  const type = response.headers.get("content-type") ?? "";
  if (!type.toLowerCase().includes("application/json")) throw new Error("Search provider returned a non-JSON response.");
  return await response.json() as Record<string, unknown>;
}

async function searchTavily(query: string, limit: number): Promise<DiscoveredBusiness[]> {
  const key = process.env.TAVILY_API_KEY?.trim();
  if (!key) throw new Error("Tavily is not configured.");
  // Use Tavily's maintained Node SDK. Its Node HTTP transport avoids relying on
  // the serverless runtime's global fetch/Undici transport for outbound API calls.
  const client = tavily({ apiKey: key, clientName: "Outreach-Agent" });
  const payload = await client.search(query, {
    topic: "general",
    searchDepth: "basic",
    maxResults: Math.min(20, limit),
    includeAnswer: false,
    includeRawContent: false,
    timeout: 30
  });
  return uniqueResults(
    payload.results.slice(0, limit).map(item => resultFrom(item.title, item.url, item.content)),
    limit
  );
}

async function searchSerper(query: string, limit: number, countryCode: string): Promise<DiscoveredBusiness[]> {
  const key = process.env.SERPER_API_KEY?.trim();
  if (!key) throw new Error("Serper is not configured.");
  const payload = await requestJson("https://google.serper.dev/search", {
    method: "POST",
    headers: { "X-API-KEY": key, "Content-Type": "application/json" },
    body: JSON.stringify({ q: query, gl: countryCode.trim().toLowerCase(), hl: "en", num: Math.min(10, limit) })
  });
  const organic = Array.isArray(payload.organic) ? payload.organic : [];
  return uniqueResults(organic.slice(0, limit).map((item: any) => resultFrom(item?.title, item?.link, item?.snippet)), limit);
}

/**
 * Production search cascade: Tavily's official Node SDK first, then Serper
 * only when its optional key is configured. Do not scrape DuckDuckGo HTML:
 * its anti-bot controls routinely block server-side/serverless requests.
 */
export async function searchBusinessesWithFallback(
  query: string,
  limit: number,
  countryCode: string
): Promise<BusinessSearchResult> {
  const maxResults = boundedLimit(limit);
  const country = countryCode.trim().toLowerCase();
  if (!/^[a-z]{2}$/.test(country)) throw new Error("A valid two-letter country code is required for regional discovery.");
  if (!query.trim()) throw new Error("A non-empty business search query is required.");

  const providers: Array<{
    name: BusinessSearchProvider;
    configured: boolean;
    search: () => Promise<DiscoveredBusiness[]>;
  }> = [
    { name: "tavily", configured: !!process.env.TAVILY_API_KEY?.trim(), search: () => searchTavily(query, maxResults) },
    { name: "serper", configured: !!process.env.SERPER_API_KEY?.trim(), search: () => searchSerper(query, maxResults, country) }
  ];
  const attemptedProviders: BusinessSearchProvider[] = [];
  const failures: string[] = [];

  for (const provider of providers) {
    if (!provider.configured) continue;
    attemptedProviders.push(provider.name);
    try {
      const results = await provider.search();
      if (!results.length) throw new Error("The provider returned no usable company website results.");
      return {
        results: results.map(item => ({ ...item, provider: provider.name } as DiscoveredBusiness & { provider: BusinessSearchProvider })),
        provider: provider.name,
        attemptedProviders
      };
    } catch (error) {
      failures.push(provider.name + ": " + safeErrorMessage(error));
    }
  }

  if (!attemptedProviders.length) {
    throw new Error("No business search provider is configured. Add TAVILY_API_KEY in Vercel Production environment variables.");
  }
  throw new Error("Business search failed. " + failures.join(" | ") +
    (process.env.SERPER_API_KEY?.trim() ? "" : " DuckDuckGo HTML scraping is disabled because it is blocked for server-side traffic; configure an optional Serper key only if you want a second provider."));
}
