export const marineContractTypes = ["tender", "rfq", "eoi", "vendor_registration", "subcontract", "partnership", "direct_outreach", "unknown"] as const;
export const marineContractStatuses = ["new", "monitoring", "qualified", "not_qualified", "proposal_preparing", "submitted", "won", "lost", "closed"] as const;

const NAMED_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", ndash: "–", mdash: "—", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”" };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] === "#") {
      const code = entity[1].toLowerCase() === "x" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
  });
}

// Scraped pages often arrive as escaped HTML (&lt;div&gt;...). Decode it, remove markup, and keep the readable text.
export function stripHtmlText(value: string): string {
  const decoded = decodeEntities(decodeEntities(value));
  return decodeEntities(decoded.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]*>/g, " "));
}

export function cleanMarineText(value: unknown, max = 2000): string {
  return typeof value === "string" ? stripHtmlText(value).replace(/\s+/g, " ").trim().slice(0, max) : "";
}

export function marinePublicHttpsUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2000) return null;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443") ||
      host === "localhost" || host.endsWith(".local") || host.endsWith(".localhost") ||
      /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)) return null;
    return url.toString();
  } catch { return null; }
}

export function marineDomainOf(value: string): string {
  try { return new URL(value).hostname.replace(/^www\./, "").toLowerCase(); } catch { return ""; }
}

export function inferMarineContractType(value: string): typeof marineContractTypes[number] {
  if (/request for quotation|\brfq\b|quote request/i.test(value)) return "rfq";
  if (/expression of interest|\beoi\b/i.test(value)) return "eoi";
  if (/vendor registration|supplier registration|prequalification/i.test(value)) return "vendor_registration";
  if (/subcontract/i.test(value)) return "subcontract";
  if (/partnership|joint venture/i.test(value)) return "partnership";
  if (/tender|invitation to bid|bid submission|procurement notice/i.test(value)) return "tender";
  return "unknown";
}

export function buildMarineSearchQuery(input: { mode: "companies" | "contracts"; service: string; location: string; keywords?: string }): string {
  const allServices = ["offshore support vessel charter", "tugboats and barges", "marine logistics and crew transfer", "ship chandling and marine supplies", "port and terminal support", "vessel maintenance and repair", "mooring and towing", "diving and subsea support", "marine equipment procurement", "crew supply and manning", "waste management and environmental services", "general marine support"];
  const selectedService = cleanMarineText(input.service, 500) || "All marine services";
  const service = /^all marine services$/i.test(selectedService) ? allServices.join(", ") : selectedService;
  const location = cleanMarineText(input.location, 180) || "the target geography";
  const extra = cleanMarineText(input.keywords, 500);
  return input.mode === "contracts"
    ? `Find current or recently announced marine services procurement opportunities in ${location}: ${service}. Prioritize official operator, port authority, NipeX, government procurement, EPC and company supplier portals. Search for tenders, RFQs, EOIs, vendor registration, vessel charter, offshore support, marine logistics and subcontracting. ${extra}. Return source pages, not generic advice.`
    : `Identify companies operating in ${location} that procure, subcontract or partner for ${service}. Prioritize oil and gas operators, offshore EPC contractors, vessel owners/operators, ports, terminals, shipyards and marine logistics firms. Find official websites, supplier/vendor registration pages and procurement contact pages. ${extra}. Return company-specific source pages.`;
}
export function buildCompanyDiscoveryQuery(input: { service: string; location: string; keywords?: string }): string {
  const service = cleanMarineText(input.service, 200).replace(/^marine services:\s*/i, "") || "marine services";
  const location = cleanMarineText(input.location, 120) || "the target geography";
  const extra = cleanMarineText(input.keywords, 200);
  return [service, "companies", location, extra, "official website contact"].filter(Boolean).join(" ");
}
export function isGenericCompanyDirectoryResult(result: { title: string; url: string; content?: string }): boolean {
  const title = cleanMarineText(result.title, 500).toLowerCase();
  const url = cleanMarineText(result.url, 2000).toLowerCase();
  const host = marineDomainOf(url);
  const genericTitle = /\b(database|directory|directories|company list|companies list|manufacturer list|manufacturers list|supplier list|suppliers list|email data|emaildata|lead list|business leads|b2b data|yellow pages|marketplace|industry overview|how to find manufacturers)\b/i;
  const directoryHost = /(^|\.)(emaildata|europages|kompass|ensun|industrynet|thomasnet|globalsources|alibaba)\./i;
  return genericTitle.test(title) || directoryHost.test(host);
}

const NON_COMPANY_HOSTS = [
  /(^|\.)(wikipedia|wikidata)\.org$/i, /(^|\.)(linkedin|facebook|instagram|x|twitter|youtube|tiktok|reddit|quora|medium|pinterest)\.(com|org)$/i,
  /(^|\.)(crunchbase|glassdoor|indeed|zoominfo|dnb|bizapedia|opencorporates|gleif|yelp|tripadvisor)\.(com|org|co\.uk)$/i,
  /(^|\.)(bloomberg|reuters|forbes|cnbc|ft|wsj|nytimes|bbc|cnn|lloydslist|marinetraffic|vesselfinder|marinelink|offshore-technology|maritime-executive)\.(com|co\.uk|org)$/i,
  /(^|\.)(google|bing|duckduckgo|yahoo)\.[a-z.]+$/i, /^news\./i
];
const NON_COMPANY_PATH = /\/(news|blog|blogs|article|articles|press|press-releases|insights|resources|directory|directories|database|tag|tags|category|categories|guide|guides|reviews|magazine|wiki|list|lists)(\/|$|\.html?$)/i;
const NON_COMPANY_TITLE = /\b(top\s+\d+|best\s+\d+|list of|guide to|how to|what is|what are|what happens|news:|blog|press release|article|market report|market size|directory|database|yellow pages|reviews?|faqs?|complaints?|privacy policy|terms (?:of|and) (?:use|service)|cookie policy)\b/i;

export function isNonCompanyResult(result: { title: string; url: string }): boolean {
  let path = "";
  try { path = new URL(result.url).pathname.toLowerCase(); } catch { return true; }
  const host = marineDomainOf(result.url);
  if (!host || NON_COMPANY_HOSTS.some(pattern => pattern.test(host))) return true;
  return NON_COMPANY_PATH.test(path) || NON_COMPANY_TITLE.test(cleanMarineText(result.title, 500));
}

export function filterIndividualCompanyResults<T extends { title: string; url: string; content?: string }>(results: T[]): T[] {
  const seen = new Set<string>();
  return results.filter((result) => {
    if (isGenericCompanyDirectoryResult(result) || isNonCompanyResult(result)) return false;
    const domain = marineDomainOf(result.url);
    const key = domain || result.url.toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function isMarineIndustry(value: string): boolean { return /^(marine services:|all marine services$)/i.test(cleanMarineText(value, 180)); }

export function buildCompanySearchQuery(input: { mode: "companies" | "contracts"; service: string; location: string; keywords?: string }): string {
  const service = cleanMarineText(input.service, 500);
  const marine = isMarineIndustry(service);
  const normalized = marine ? service.replace(/^marine services:\s*/i, "") : service;
  const queryInput = { ...input, service: normalized || (marine ? "All marine services" : "All manufacturing sectors") };
  return marine ? buildMarineSearchQuery(queryInput) : buildManufacturingSearchQuery(queryInput);
}

export function buildManufacturingSearchQuery(input: { mode: "companies" | "contracts"; service: string; location: string; keywords?: string }): string {
  const sectors = [
    "pharmaceuticals and medical products", "food and beverage processing", "chemicals and petrochemicals",
    "plastics and rubber", "textiles and apparel", "electronics and electrical equipment",
    "automotive and components", "building materials and cement", "machinery and industrial equipment",
    "metals and fabrication", "packaging and paper", "consumer goods", "agro-processing",
    "marine and shipbuilding"
  ];
  const selected = cleanMarineText(input.service, 500) || "All manufacturing sectors";
  const sector = /^all manufacturing sectors$/i.test(selected) ? sectors.join(", ") : selected;
  const location = cleanMarineText(input.location, 180) || "the target geography";
  const extra = cleanMarineText(input.keywords, 500);
  return input.mode === "contracts"
    ? `Find current or recently announced manufacturing procurement opportunities in ${location}: ${sector}. Prioritize official manufacturer, industrial group, government procurement, EPC, distributor and company supplier portals. Search for tenders, RFQs, EOIs, vendor registration, contract manufacturing, raw-material supply, packaging, maintenance and subcontracting. ${extra}. Return source pages, not generic advice.`
    : `Identify manufacturers and industrial companies operating in ${location} in these sectors: ${sector}. Search for manufacturers, factories, processors, industrial suppliers and companies that procure raw materials, components, packaging, equipment or outsourced services. Prioritize official manufacturer websites and named industrial companies. Return a separate result for each individual company, with the company name in the result title and its own official website. Exclude generic manufacturer databases, email/contact lists, directories, marketplaces, lead-generation pages, articles about the manufacturing sector and pages that merely describe a database. Do not return a database or directory as if it were a manufacturer. Include official supplier/vendor registration, procurement contacts or public contact forms only when they belong to that specific company. ${extra}.`;
}

