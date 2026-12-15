import { cleanMarineText } from "./marine-discovery";

export type RegistryCandidate = {
  source: "opencorporates";
  jurisdictionCode: string;
  registrationNumber: string;
  companyName: string;
  companyStatus: string | null;
  companyType: string | null;
  registeredLocation: string | null;
  registryUrl: string | null;
};

export type RegistrySearchResult = {
  candidates: RegistryCandidate[];
  page: number;
  totalPages: number | null;
  totalCount: number | null;
};

function requiredToken(): string {
  const token = process.env.OPENCORPORATES_API_TOKEN?.trim();
  if (!token) throw new Error("OpenCorporates is not configured. Add OPENCORPORATES_API_TOKEN to the server environment.");
  return token;
}

export async function searchRegisteredCompanies(input: {
  query: string;
  jurisdictionCode?: string;
  page?: number;
}): Promise<RegistrySearchResult> {
  const token = requiredToken();
  const query = cleanMarineText(input.query, 120);
  if (!query) throw new Error("Enter an industry, company name or registration number to search the registry.");
  const page = Math.max(1, Math.min(1000, Math.floor(input.page || 1)));
  const jurisdictionCode = cleanMarineText(input.jurisdictionCode || "ng", 12).toLowerCase();
  const url = new URL("https://api.opencorporates.com/v0.4/companies/search");
  url.searchParams.set("q", query);
  url.searchParams.set("jurisdiction_code", jurisdictionCode);
  url.searchParams.set("order", "score");
  url.searchParams.set("per_page", "100");
  url.searchParams.set("page", String(page));
  url.searchParams.set("api_token", token);
  const response = await fetch(url, {
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
    headers: { Accept: "application/json", "User-Agent": "ProjectBezos/1.0 company prospect discovery" }
  });
  if (response.status === 401 || response.status === 403) throw new Error("OpenCorporates rejected the API token. Check OPENCORPORATES_API_TOKEN.");
  if (response.status === 429) throw new Error("OpenCorporates rate limit reached. Wait before loading another registry page.");
  if (!response.ok) throw new Error("OpenCorporates registry search failed with HTTP " + response.status + ".");
  const payload = await response.json();
  const results = payload?.results;
  const entries = Array.isArray(results?.companies) ? results.companies : [];
  const candidates: RegistryCandidate[] = entries.flatMap((entry: any) => {
    const item = entry?.company;
    if (!item?.name || !item?.company_number || !item?.jurisdiction_code) return [];
    const registrationNumber = cleanMarineText(String(item.company_number), 100);
    return [{
      source: "opencorporates" as const,
      jurisdictionCode: cleanMarineText(item.jurisdiction_code, 12).toLowerCase(),
      registrationNumber,
      companyName: cleanMarineText(item.name, 240),
      companyStatus: cleanMarineText(item.current_status, 100) || null,
      companyType: cleanMarineText(item.company_type, 100) || null,
      registeredLocation: cleanMarineText(item.registered_address_in_full, 500) || null,
      registryUrl: typeof item.opencorporates_url === "string" ? item.opencorporates_url : null
    }];
  });
  const totalCount = Number.isFinite(results?.total_count) ? Number(results.total_count) : null;
  const totalPages = Number.isFinite(results?.total_pages) ? Number(results.total_pages) : null;
  return { candidates, page, totalPages, totalCount };
}

export function companyNameSimilarity(left: string, right: string): number {
  const normalize = (value: string) => value.toLowerCase()
    .replace(/\b(limited|ltd|plc|llc|incorporated|inc|company|co|group|holdings)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/).filter(token => token.length > 2);
  const a = new Set(normalize(left));
  const b = new Set(normalize(right));
  if (!a.size || !b.size) return 0;
  const overlap = [...a].filter(token => b.has(token)).length;
  return overlap / Math.max(1, Math.min(a.size, b.size));
}
