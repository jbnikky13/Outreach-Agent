import { isIP } from "node:net";
import { lookup } from "node:dns/promises";

export type DiscoveredBusiness = { name: string; website: string; snippet: string; sourceUrl: string };
export type FormField = { name: string; id: string; type: string; label: string; required: boolean; suggestedValue: string; confidence: "high" | "medium" | "low" };

export function normalizeWebsite(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    const host = url.hostname.toLowerCase();
    if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ||
        host === "0.0.0.0" || host === "::1" || isIP(host) === 4 && (
          host.startsWith("10.") || host.startsWith("127.") || host.startsWith("192.168.") ||
          /^172\.(1[6-9]|2\d|3[01])\./.test(host) || host.startsWith("169.254.")
        )) return null;
    url.hash = "";
    url.search = "";
    url.pathname = url.pathname.replace(/\/$/, "") || "/";
    return url.toString();
  } catch { return null; }
}

export function mapContactFields(html: string, profile: {
  sender_email: string; postal_address: string | null; personnel_name: string | null; inquiry_message: string;
}): FormField[] {
  const forms = html.match(/<form\b[\s\S]*?<\/form>/gi) ?? [];
  const output: FormField[] = [];
  for (const form of forms) {
    const controls = form.match(/<(?:input|textarea|select)\b[^>]*>/gi) ?? [];
    for (const control of controls) {
      const attr = (name: string) => control.match(new RegExp("(?:^|\\s)" + name + "=[\\\"']([^\\\"']*)[\\\"']", "i"))?.[1] ?? "";
      const type = (attr("type") || (control.toLowerCase().startsWith("<textarea") ? "textarea" : "text")).toLowerCase();
      if (["hidden","submit","button","reset","file","checkbox","radio","password"].includes(type)) continue;
      const name = attr("name"), id = attr("id"), placeholder = attr("placeholder"), aria = attr("aria-label");
      const label = [aria, placeholder, name, id].filter(Boolean).join(" ").toLowerCase();
      let suggestedValue = "", confidence: FormField["confidence"] = "low";
      if (/email|e-mail/.test(label) || type === "email") { suggestedValue = profile.sender_email; confidence = "high"; }
      else if (/message|comment|inquiry|enquiry|details/.test(label) || type === "textarea") { suggestedValue = profile.inquiry_message; confidence = profile.inquiry_message ? "high" : "low"; }
      else if (/address|street|postal|zip|postcode/.test(label)) { suggestedValue = profile.postal_address ?? ""; confidence = suggestedValue ? "medium" : "low"; }
      else if (/name|contact|person/.test(label)) { suggestedValue = profile.personnel_name ?? ""; confidence = suggestedValue ? "medium" : "low"; }
      if (suggestedValue) output.push({ name, id, type, label: label.slice(0,160), required: /required/i.test(control), suggestedValue, confidence });
    }
  }
  return output.slice(0,40);
}

/**
 * Brave Search accepts at most 20 results per request. Geographic samples may
 * contain up to 50 records, so fetch bounded pages and deduplicate by hostname.
 */
export async function searchBusinesses(query: string, limit: number, countryCode: string): Promise<DiscoveredBusiness[]> {
  const key = process.env.BRAVE_SEARCH_API_KEY?.trim();
  if (!key) throw new Error("Business discovery is not configured. Add BRAVE_SEARCH_API_KEY to the deployment environment before running discovery.");
  const boundedLimit = Math.min(50, Math.max(1, Math.floor(limit)));
  const country = countryCode.trim().toLowerCase();
  if (!/^[a-z]{2}$/.test(country)) throw new Error("A valid two-letter country code is required for regional discovery.");
  const found = new Map<string, DiscoveredBusiness>();

  for (let offset = 0; offset < Math.ceil(boundedLimit / 20) && found.size < boundedLimit; offset++) {
    const url = new URL("https://api.search.brave.com/res/v1/web/search");
    url.searchParams.set("q", query);
    url.searchParams.set("count", String(Math.min(20, boundedLimit - found.size)));
    url.searchParams.set("offset", String(offset));
    url.searchParams.set("country", country);
    url.searchParams.set("search_lang", "en");
    url.searchParams.set("safesearch", "moderate");
    url.searchParams.set("result_filter", "web");
    const response = await fetch(url, {
      headers: { "X-Subscription-Token": key, "Accept": "application/json" },
      signal: AbortSignal.timeout(12000)
    });
    if (!response.ok) throw new Error("Business search provider returned " + response.status + ".");
    const payload = await response.json();
    const values = Array.isArray(payload?.web?.results) ? payload.web.results : [];
    for (const item of values) {
      const website = normalizeWebsite(String(item?.url ?? ""));
      if (!website) continue;
      const parsed = new URL(website);
      const domain = parsed.hostname.replace(/^www\./, "");
      if (found.has(domain)) continue;
      const name = String(item?.title ?? "").trim().slice(0,200);
      if (!name) continue;
      found.set(domain, {
        name, website,
        snippet: String(item?.description ?? "").slice(0,1000),
        sourceUrl: String(item?.url ?? website)
      });
      if (found.size >= boundedLimit) break;
    }
    if (payload?.query?.more_results_available === false || values.length < 20) break;
  }
  return [...found.values()].slice(0, boundedLimit);
}

function isPrivateAddress(address: string): boolean {
  const lower = address.toLowerCase();
  if (lower === "::1" || lower === "::" || lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("fe80:")) return true;
  if (isIP(address) !== 4) return false;
  const p = address.split(".").map(Number);
  return p[0] === 0 || p[0] === 10 || p[0] === 127 || p[0] === 169 && p[1] === 254 ||
    p[0] === 172 && p[1] >= 16 && p[1] <= 31 || p[0] === 192 && p[1] === 168 || p[0] >= 224;
}

export async function inspectContactPage(website: string): Promise<{ contactPageUrl: string | null; fields: FormField[] }> {
  const safe = normalizeWebsite(website);
  if (!safe) return { contactPageUrl: null, fields: [] };
  const base = new URL(safe);
  try {
    const addresses = await lookup(base.hostname, { all: true, verbatim: true });
    if (!addresses.length || addresses.some(item => isPrivateAddress(item.address))) return { contactPageUrl: null, fields: [] };
  } catch { return { contactPageUrl: null, fields: [] }; }
  const candidates = [safe, new URL("/contact", base).toString(), new URL("/contact-us", base).toString()];
  for (const candidate of candidates) {
    try {
      const url = new URL(candidate);
      if (url.hostname !== base.hostname) continue;
      const response = await fetch(url, {
        redirect: "manual", headers: { "user-agent": "OutreachAgentResearch/1.0", accept: "text/html" },
        signal: AbortSignal.timeout(7000)
      });
      if (response.status >= 300 && response.status < 400) continue;
      const type = response.headers.get("content-type") ?? "";
      if (!response.ok || !type.includes("text/html")) continue;
      const html = (await response.text()).slice(0, 750_000);
      if (/<form\b[\s\S]*?<\/form>/i.test(html)) return { contactPageUrl: candidate, fields: [] };
    } catch { /* inaccessible page: continue to next same-origin candidate */ }
  }
  return { contactPageUrl: null, fields: [] };
}
