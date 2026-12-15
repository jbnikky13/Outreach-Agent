export const marineContractTypes = ["tender", "rfq", "eoi", "vendor_registration", "subcontract", "partnership", "direct_outreach", "unknown"] as const;
export const marineContractStatuses = ["new", "monitoring", "qualified", "not_qualified", "proposal_preparing", "submitted", "won", "lost", "closed"] as const;

export function cleanMarineText(value: unknown, max = 2000): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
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
  const location = cleanMarineText(input.location, 180) || "Nigeria and Gulf of Guinea";
  const extra = cleanMarineText(input.keywords, 500);
  return input.mode === "contracts"
    ? `Find current or recently announced marine services procurement opportunities in ${location}: ${service}. Prioritize official operator, port authority, NipeX, government procurement, EPC and company supplier portals. Search for tenders, RFQs, EOIs, vendor registration, vessel charter, offshore support, marine logistics and subcontracting. ${extra}. Return source pages, not generic advice.`
    : `Identify companies operating in ${location} that procure, subcontract or partner for ${service}. Prioritize oil and gas operators, offshore EPC contractors, vessel owners/operators, ports, terminals, shipyards and marine logistics firms. Find official websites, supplier/vendor registration pages and procurement contact pages. ${extra}. Return company-specific source pages.`;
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
  const location = cleanMarineText(input.location, 180) || "Nigeria and West Africa";
  const extra = cleanMarineText(input.keywords, 500);
  return input.mode === "contracts"
    ? `Find current or recently announced manufacturing procurement opportunities in ${location}: ${sector}. Prioritize official manufacturer, industrial group, government procurement, EPC, distributor and company supplier portals. Search for tenders, RFQs, EOIs, vendor registration, contract manufacturing, raw-material supply, packaging, maintenance and subcontracting. ${extra}. Return source pages, not generic advice.`
    : `Identify manufacturers and industrial companies operating in ${location} in these sectors: ${sector}. Search for manufacturers, factories, processors, industrial suppliers and companies that procure raw materials, components, packaging, equipment or outsourced services. Prioritize official company websites, supplier/vendor registration pages, procurement contacts and public contact forms. ${extra}. Return company-specific source pages.`;
}

