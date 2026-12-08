import { isIP } from "node:net";
import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";

export type DiscoveredBusiness = { name: string; website: string; snippet: string; sourceUrl: string };
export type FormField = { name: string; id: string; type: string; label: string; required: boolean; suggestedValue: string; confidence: "high" | "medium" | "low" };

export function normalizeWebsite(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    const host = url.hostname.toLowerCase();
    if (url.port && url.port !== "443") return null;
    if (isIP(host) !== 0 || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ||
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

function decodeHtmlText(value: string): string {
  return value
    .replace(/<script\\b[\\s\\S]*?<\\/script>/gi, " ")
    .replace(/<style\\b[\\s\\S]*?<\\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;|&#34;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\\s+/g, " ")
    .trim();
}

function readAttribute(tag: string, name: string): string {
  const escaped = name.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&");
  return tag.match(new RegExp("(?:^|\\\\s)" + escaped + "\\\\s*=\\\\s*([\"'])([\\\\s\\\\S]*?)\\\\1", "i"))?.[2] ?? "";
}

export function mapContactFields(html: string, profile: {
  sender_email: string; postal_address: string | null; personnel_name: string | null; inquiry_message: string;
}): FormField[] {
  const forms = html.match(/<form\\b[\\s\\S]*?<\\/form>/gi) ?? [];
  const output: FormField[] = [];
  for (const form of forms) {
    const labels = [...form.matchAll(/<label\\b([^>]*)>([\\s\\S]*?)<\\/label>/gi)].map(match => ({
      forId: readAttribute(match[1], "for"),
      text: decodeHtmlText(match[2])
    }));
    const controls = form.match(/<(?:input|textarea|select)\\b[^>]*>/gi) ?? [];
    for (const control of controls) {
      const type = (readAttribute(control, "type") || (control.toLowerCase().startsWith("<textarea") ? "textarea" : "text")).toLowerCase();
      if (["hidden","submit","button","reset","file","checkbox","radio","password","image"].includes(type)) continue;
      const name = readAttribute(control, "name"), id = readAttribute(control, "id");
      const placeholder = readAttribute(control, "placeholder"), aria = readAttribute(control, "aria-label");
      const labelledBy = readAttribute(control, "aria-labelledby").split(/\\s+/).filter(Boolean);
      const associated = labels.filter(label => label.forId && label.forId === id || !label.forId && id && new RegExp("<(?:input|textarea|select)\\\\b[^>]*\\\\bid=[\\\\\"']" + id.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&") + "[\\\\\"'][^>]*>", "i").test(label.text)).map(label => label.text);
      const labelledText = labelledBy.map(labelId => {
        const found = form.match(new RegExp("<([a-z][a-z0-9]*)\\\\b[^>]*\\\\bid=[\\\\\"']" + labelId.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&") + "[\\\\\"'][^>]*>([\\\\s\\\\S]*?)<\\\\/\\\\1>", "i"));
        return found ? decodeHtmlText(found[2]) : "";
      }).filter(Boolean);
      const label = [aria, ...associated, ...labelledText, placeholder, name, id, readAttribute(control, "autocomplete")].filter(Boolean).join(" ").toLowerCase();
      let suggestedValue = "", confidence: FormField["confidence"] = "low";
      if (/email|e-mail/.test(label) || type === "email" || /email/.test(readAttribute(control, "autocomplete"))) {
        suggestedValue = profile.sender_email; confidence = "high";
      } else if (/message|comment|inquiry|enquiry|details|how can we help|description/.test(label) || type === "textarea") {
        suggestedValue = profile.inquiry_message; confidence = profile.inquiry_message ? "high" : "low";
      } else if (/address|street|postal|zip|postcode/.test(label)) {
        suggestedValue = profile.postal_address ?? ""; confidence = suggestedValue ? "medium" : "low";
      } else if (/contact.?name|full.?name|your.?name|personnel|first.?name|last.?name/.test(label)) {
        suggestedValue = profile.personnel_name ?? ""; confidence = suggestedValue ? "medium" : "low";
      }
      if (suggestedValue) output.push({
        name, id, type, label: label.slice(0, 240),
        required: /\\brequired\\b/i.test(control) || readAttribute(control, "aria-required").toLowerCase() === "true",
        suggestedValue, confidence
      });
    }
  }
  return output.slice(0, 40);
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
  const family = isIP(address);
  if (family === 6) return lower.startsWith("::ffff:") || lower === "::1" || lower === "::" ||
    lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("fe80:") ||
    lower.startsWith("ff") || lower.startsWith("2001:db8:");
  if (family !== 4) return true;
  const p = address.split(".").map(Number);
  return p[0] === 0 || p[0] === 10 || p[0] === 127 || p[0] === 169 && p[1] === 254 ||
    p[0] === 172 && p[1] >= 16 && p[1] <= 31 || p[0] === 192 && (p[1] === 168 || p[1] === 0 || p[1] === 2) ||
    p[0] === 100 && p[1] >= 64 && p[1] <= 127 || p[0] === 198 && (p[1] === 18 || p[1] === 19 || p[1] === 51 && p[2] === 100) ||
    p[0] === 203 && p[1] === 0 && p[2] === 113 || p[0] >= 224;
}

type SafeHtmlResponse = { status: number; contentType: string; html: string };

/** Fetch HTTPS through a validated, pinned public IP to prevent DNS-rebinding SSRF. */
export async function fetchPublicHtml(rawUrl: string): Promise<SafeHtmlResponse | null> {
  const safe = normalizeWebsite(rawUrl);
  if (!safe) return null;
  const url = new URL(safe);
  let address: { address: string; family: number };
  try {
    const addresses = await dnsLookup(url.hostname, { all: true, verbatim: true });
    if (!addresses.length || addresses.some(item => isPrivateAddress(item.address))) return null;
    address = addresses[0];
  } catch { return null; }

  return new Promise((resolve, reject) => {
    const req = httpsRequest({
      hostname: address.address,
      family: address.family,
      port: 443,
      method: "GET",
      path: url.pathname + url.search,
      servername: url.hostname,
      headers: { Host: url.hostname, Accept: "text/html", "User-Agent": "OutreachAgentResearch/1.0" }
    }, response => {
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer | string) => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += buffer.length;
        if (size > 750_000) {
          req.destroy(new Error("Contact page exceeds the inspection size limit."));
          return;
        }
        chunks.push(buffer);
      });
      response.on("end", () => resolve({
        status: response.statusCode ?? 0,
        contentType: response.headers["content-type"] ?? "",
        html: Buffer.concat(chunks).toString("utf8")
      }));
      response.on("error", reject);
    });
    req.setTimeout(7000, () => req.destroy(new Error("Contact page inspection timed out.")));
    req.on("error", reject);
    req.end();
  });
}

export async function inspectContactPage(website: string): Promise<{ contactPageUrl: string | null; fields: FormField[] }> {
  const safe = normalizeWebsite(website);
  if (!safe) return { contactPageUrl: null, fields: [] };
  const base = new URL(safe);
  const candidates = [safe, new URL("/contact", base).toString(), new URL("/contact-us", base).toString()];
  for (const candidate of candidates) {
    try {
      const url = new URL(candidate);
      if (url.hostname !== base.hostname) continue;
      const response = await fetchPublicHtml(candidate);
      if (!response || response.status < 200 || response.status >= 300 || !response.contentType.toLowerCase().includes("text/html")) continue;
      if (/<form\b[\s\S]*?<\/form>/i.test(response.html)) return { contactPageUrl: candidate, fields: [] };
    } catch { /* inaccessible page: continue to next same-origin candidate */ }
  }
  return { contactPageUrl: null, fields: [] };
}
