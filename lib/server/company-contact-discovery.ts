import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { cleanMarineText, isNonCompanyResult, marineDomainOf, marinePublicHttpsUrl } from "./marine-discovery";
import { buildSignedWorkerInspectionRequest } from "./submission-dispatch";

export type DiscoveredField = { name: string; id?: string; label: string; type: string; required: boolean; placeholder?: string; autocomplete?: string; disabled?: boolean; readOnly?: boolean; options?: string[] };
export type DiscoveredContact = {
  officialWebsite: string;
  companyName: string;
  contactUrl: string | null;
  formAction: string | null;
  method: "GET" | "POST" | null;
  fields: DiscoveredField[];
  submissionMode: "direct" | "manual" | "no_form";
  reason: string;
};

const DIRECTORY_HOST = /(^|\.)(emaildata|europages|kompass|ensun|industrynet|thomasnet|globalsources|alibaba|zoominfo|crunchbase)\./i;
const ARTICLE_TITLE = /\b(news|blog|press release|article|industry report|market report|top \d+|list of|directory|database|marketplace|yellow pages)\b/i;
const MANUFACTURING_SIGNAL = /\b(manufactur(?:e|er|ers|ing)|factory|factories|plant|industrial|production|processing|packaging|pharmaceutical|chemicals|plastics|textile|machinery|steel|cement)\b/i;
const MARINE_SIGNAL = /\b(marine|maritime|offshore|vessel|shipyard|shipbuilding|ship.?repair|tugboat|barge|port|terminal|mooring|towage|dredging|subsea|diving|crew transfer|ship chandling)\b/i;
// Sites label their inquiry pages in many ways. Match the visible link text and the URL slug together.
const CONTACT_LINK = /(contact|contactus|get[\s_-]*in[\s_-]*touch|reach[\s_-]*(us|out)|talk[\s_-]*(to[\s_-]*us|with[\s_-]*us)|write[\s_-]*(to[\s_-]*us|us)|message[\s_-]*us|send[\s_-]*(us[\s_-]*)?(a[\s_-]*)?(message|enquiry|inquiry)|email[\s_-]*us|enqui(ry|ries)|inquir(y|ies)|request[\s_-]*(a[\s_-]*)?(quote|quotation|info|information|callback|demo|consultation)|get[\s_-]*(a[\s_-]*)?quote|quote[\s_-]*request|rfq|sales[\s_-]*(enquiry|inquiry|contact)|supplier|vendor|procurement|sourcing|partner|distributor|become[\s_-]*a[\s_-]*(supplier|partner|distributor|vendor)|registration|customer[\s_-]*(service|care|support)|support|help[\s_-]*desk|connect[\s_-]*with[\s_-]*us|book[\s_-]*(a[\s_-]*)?(call|meeting|demo)|feedback)/i;
export function contactLinkMatches(label: string, href: string): boolean {
  return CONTACT_LINK.test(label + " " + href);
}

function decode(value: string): string {
  return value.replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">");
}
function stripTags(value: string): string {
  return decode(value.replace(/<script\b[\s\S]*?<\/script>/gi, " ").replace(/<style\b[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}
function attr(tag: string, name: string): string {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = tag.match(new RegExp("\\b" + escaped + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", "i"));
  return decode(match?.[1] ?? match?.[2] ?? match?.[3] ?? "");
}
function resolvePublic(value: string, base: string): string | null {
  try { return marinePublicHttpsUrl(new URL(value, base).toString()); } catch { return null; }
}
async function assertPublicHost(url: URL): Promise<void> {
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) throw new Error("Private host");
  if (isIP(host)) {
    if (host === "::1" || /^f[cd]|^fe[89ab]/i.test(host) || /^127\.|^10\.|^192\.168\.|^169\.254\.|^172\.(1[6-9]|2\d|3[01])\.|^0\./.test(host)) throw new Error("Private IP");
    return;
  }
  const records = await lookup(host, { all: true, verbatim: true });
  if (!records.length || records.some(({ address }) => isIP(address) === 4
    ? /^127\.|^10\.|^192\.168\.|^169\.254\.|^172\.(1[6-9]|2\d|3[01])\.|^0\./.test(address)
    : address === "::1" || /^f[cd]|^fe[89ab]/i.test(address))) throw new Error("Host resolves to a non-public address");
}
async function safeFetch(input: string): Promise<{ url: string; html: string }> {
  let current = new URL(input);
  for (let hop = 0; hop <= 3; hop++) {
    const safe = marinePublicHttpsUrl(current.toString());
    if (!safe) throw new Error("Only public HTTPS pages are supported");
    current = new URL(safe);
    await assertPublicHost(current);
    const response = await fetch(current, { redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(9000),
      headers: { "User-Agent": "ProjectBezosCompanyVerifier/1.0", Accept: "text/html,application/xhtml+xml" } });
    if ([301,302,303,307,308].includes(response.status)) {
      const location = response.headers.get("location");
      if (!location || hop === 3) throw new Error("Invalid redirect");
      const next = new URL(location, current);
      if (next.origin !== current.origin) throw new Error("Cross-domain redirect rejected");
      current = next; continue;
    }
    if (!response.ok || !/text\/html|application\/xhtml\+xml/i.test(response.headers.get("content-type") || "")) throw new Error("Not an accessible HTML company page");
    return { url: current.toString(), html: (await response.text()).slice(0, 1_000_000) };
  }
  throw new Error("Redirect limit exceeded");
}
export function companyNameFrom(html: string): string {
  const cleanName = (value: string) => cleanMarineText(stripTags(value), 180)
    .replace(/\s*[|–—-]\s*(home|official website|contact us|special offers|products|collections).*$/i, "").trim();
  // Prefer a structured organization identity; collection headings are not company names.
  for (const match of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const parsed = JSON.parse(match[1]);
      const queue: any[] = Array.isArray(parsed) ? [...parsed] : [parsed];
      while (queue.length) {
        const item = queue.shift();
        if (!item || typeof item !== "object") continue;
        if (Array.isArray(item)) { queue.push(...item); continue; }
        const types = Array.isArray(item["@type"]) ? item["@type"] : [item["@type"]];
        if (types.some((type: unknown) => typeof type === "string" && /^(organization|corporation|localbusiness|manufacturer)$/i.test(type)) && typeof item.name === "string") {
          const name = cleanName(item.name);
          if (name) return name;
        }
        if (Array.isArray(item["@graph"])) queue.push(...item["@graph"]);
      }
    } catch { /* Ignore malformed structured data. */ }
  }
  const siteName = html.match(/<meta\b[^>]*property=["']og:site_name["'][^>]*content=["']([^"']+)["']/i)
    || html.match(/<meta\b[^>]*content=["']([^"']+)["'][^>]*property=["']og:site_name["']/i);
  if (siteName?.[1]) return cleanName(siteName[1]);
  const title = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  if (title?.[1]) {
    const parts = stripTags(title[1]).split(/\s+[|–—]\s+/).map(cleanName).filter(Boolean);
    const preferred = parts.at(-1);
    if (preferred && !/^(home|contact us|special offers|products|collections)$/i.test(preferred)) return preferred;
    const full = cleanName(title[1]);
    if (full && !/^(home|contact us|special offers|products|collections)$/i.test(full)) return full;
  }
  const h1 = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  const heading = cleanName(h1?.[1] || "");
  return /^(home|contact us|special offers|products|collections)$/i.test(heading) ? "" : heading;
}
function discoverLinks(html: string, pageUrl: string, origin: string): string[] {
  const links: string[] = [];
  for (const match of html.matchAll(/<a\b[^>]*>/gi)) {
    const tag = match[0], href = attr(tag, "href");
    const label = stripTags(tag) || attr(tag, "aria-label") || attr(tag, "title");
    if (!href || !contactLinkMatches(label, href)) continue;
    const url = resolvePublic(href, pageUrl);
    if (url && new URL(url).origin === origin && !links.includes(url)) links.push(url);
  }
  return links.slice(0, 8);
}
function isNonContactForm(context: string, fields: Array<{ name?: string; id?: string; label?: string; placeholder?: string }> = []): boolean {
  const fieldSignal = fields.map(field => [field.name, field.id, field.label, field.placeholder].filter(Boolean).join(" ")).join(" ");
  // Shopify newsletter forms commonly expose updates[] / contact[tags] instead of a newsletter form ID.
  // Keep form-level marketing labels distinct from optional checkbox fields on a real inquiry form.
  const contextSignal = context.toLowerCase();
  const fieldOnlySignal = fieldSignal.toLowerCase();
  return /newsletter|subscribe|subscription|mailing.?list|search|searcher|login|sign.?in|sign.?up|signup|register|account|add.?to.?cart|cart|checkout|otp|one.?time|password|forgot|track.?order|reset/.test(contextSignal)
    || /marketing.?preferences|promotional.?updates|updates\[\]|contact\[tags\]|\bsearch\b|one.?time|password/.test(fieldOnlySignal);
}
function escapeRegExp(value: string): string { return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
export function inspectOfficialHtmlForm(html: string, pageUrl: string) {
  const candidates: Array<{ action: string; method: "GET" | "POST"; fields: DiscoveredField[]; manualReason: string | null; score: number }> = [];
  for (const match of html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/gi)) {
    const block = match[0], open = block.match(/^<form\b[^>]*>/i)?.[0] || "";
    // An action of "#" (or none) is a script-driven form with no real endpoint to submit to.
    const rawAction = attr(open, "action").trim();
    if (rawAction.startsWith("#")) continue;
    const action = resolvePublic(rawAction || pageUrl, pageUrl);
    if (!action || new URL(action).origin !== new URL(pageUrl).origin) continue;
    const method = attr(open, "method").toUpperCase() === "POST" ? "POST" as const : "GET" as const;
    const context = (attr(open, "id") + " " + attr(open, "name") + " " + attr(open, "class") + " " + attr(open, "aria-label") + " " + action).toLowerCase();
    if (isNonContactForm(context)) continue;
    const fields: DiscoveredField[] = [];
    for (const item of block.matchAll(/<(input|textarea|select)\b[^>]*>(?:([\s\S]*?)<\/\1>)?/gi)) {
      const tag = item[0], kind = item[1].toLowerCase();
      const type = (attr(tag, "type") || (kind === "input" ? "text" : kind)).toLowerCase();
      const name = attr(tag, "name");
      if ((!name && !attr(tag, "id")) || ["hidden","submit","button","reset"].includes(type)) continue;
      const id = attr(tag, "id");
      const labelMatch = id ? [...block.matchAll(/<label\b[^>]*>[\s\S]*?<\/label>/gi)].find(label => {
        const openLabel = label[0].match(/^<label\b[^>]*>/i)?.[0] || "";
        return attr(openLabel, "for") === id;
      }) : null;
      const label = cleanMarineText(stripTags(labelMatch?.[0] || attr(tag, "aria-label") || attr(tag, "placeholder") || name.replace(/[_-]/g, " ")), 120);
      const options = kind === "select" ? [...(item[2] || "").matchAll(/<option\b[^>]*>([\s\S]*?)<\/option>/gi)].map(option => stripTags(option[1])).filter(Boolean).slice(0, 30) : undefined;
      fields.push({ name, id: id || undefined, label, type, required: /\brequired\b/i.test(tag), placeholder: attr(tag, "placeholder") || undefined, autocomplete: attr(tag, "autocomplete") || undefined, disabled: /\bdisabled\b/i.test(tag), readOnly: /\breadonly\b/i.test(tag), ...(options?.length ? { options } : {}) });
    }
    if (!fields.length || isNonContactForm(context, fields)) continue;
    const antiBotMarkup = /<(?:iframe|div|section)\b[^>]*(?:captcha|recaptcha|hcaptcha|turnstile|cf-challenge)|verify you are human|complete the captcha/i.test(block + html.slice(0, 50000));
    const supportedTypes = ["text","email","tel","url","number","search","date","datetime-local","month","time","textarea","select"];
    const unsupported = fields.some(field => field.type === "file" || (field.required && (!supportedTypes.includes(field.type) || field.disabled || field.readOnly)));
    const multipart = /enctype=["']multipart\/form-data["']/i.test(open);
    const reason = method !== "POST" ? "Form uses GET; personal information must not be placed in a URL."
      : multipart || unsupported ? "This form includes an unsupported upload or interactive field."
      : null;
    const fieldText = fields.map(field => field.label + " " + field.name).join(" ").toLowerCase();
    const relevant = ["email","message","contact","name","company","organisation","organization","phone","address","subject","inquiry","enquiry","supplier","procurement","query","question","requirement","comments","comment","details","description","enquire","how can we help","project","quantity","product","feedback","tell us"].filter(term => fieldText.includes(term)).length;
    const score = fields.length + relevant * 5 + (method === "POST" ? 4 : 0) + (antiBotMarkup ? 1 : 0);
    candidates.push({ action, method, fields: fields.slice(0, 40), manualReason: reason, score });
  }
  candidates.sort((a, b) => Number(!!a.manualReason) - Number(!!b.manualReason) || b.score - a.score);
  const selected = candidates[0];
  if (!selected) return null;
  return {
    action: selected.action, method: selected.method, fields: selected.fields,
    manualReason: selected.manualReason,
    captchaHandoffExpected: /<(?:iframe|div|section)\b[^>]*(?:captcha|recaptcha|hcaptcha|turnstile|cf-challenge)|verify you are human|complete the captcha/i.test(html.slice(0, 50000))
  };
}
async function inspectRenderedOfficialForm(pageUrl: string): Promise<{
  action: string; method: "GET" | "POST"; fields: DiscoveredField[]; manualReason: string | null;
} | null> {
  const workerUrl = process.env.PROJECT_BEZOS_WORKER_URL?.trim();
  const workerSecret = process.env.PROJECT_BEZOS_WORKER_SECRET?.trim();
  if (!workerUrl || !workerSecret) return null;
  try {
    const signed = buildSignedWorkerInspectionRequest({ workerUrl, workerSecret, pageUrl, timestamp: String(Date.now()) });
    const response = await fetch(signed.url, {
      method: "POST", headers: signed.headers, body: signed.body,
      cache: "no-store", signal: AbortSignal.timeout(13000)
    });
    if (!response.ok) return null;
    const payload = await response.json() as any;
    if (payload?.status !== "inspected" || !Array.isArray(payload.forms)) return null;
    const origin = new URL(pageUrl).origin;
    const candidates = payload.forms.filter((form: any) => {
      try {
        if (!form?.action || new URL(form.action).origin !== origin || !Array.isArray(form.fields) || !form.fields.length) return false;
        const context = [form.id, form.name, form.context, form.action].join(" ").toLowerCase();
        return !isNonContactForm(context, form.fields);
      } catch { return false; }
    }).map((form: any) => {
      const fields: DiscoveredField[] = form.fields.filter((field: any) => field?.name || field?.id).slice(0, 40).map((field: any) => ({
        name: cleanMarineText(field?.name || "", 120), id: cleanMarineText(field?.id || "", 120) || undefined,
        label: cleanMarineText(field?.label || field?.placeholder || field?.name || field?.id || "Form field", 120),
        type: cleanMarineText(field?.type || "text", 40).toLowerCase(),
        required: field?.required === true, placeholder: cleanMarineText(field?.placeholder || "", 120) || undefined,
        autocomplete: cleanMarineText(field?.autocomplete || "", 80) || undefined,
        disabled: field?.disabled === true, readOnly: field?.readOnly === true,
        options: Array.isArray(field?.options) ? field.options.map((option: any) => cleanMarineText(option?.value || option?.label || "", 120)).filter(Boolean).slice(0, 30) : undefined
      }));
      const method = String(form.method || "GET").toUpperCase() === "POST" ? "POST" as const : "GET" as const;
      const supported = ["text","email","tel","url","number","search","date","datetime-local","month","time","textarea","select"];
      const unsupported = form.fields.some((field: any) => String(field?.type || "text").toLowerCase() === "file" || (field?.required === true && (!field?.name && !field?.id || field?.disabled === true || field?.readOnly === true || !supported.includes(String(field?.type || "text").toLowerCase())))) || fields.some(field => field.type === "file" || (field.required && (!supported.includes(field.type) || field.disabled || field.readOnly)));
      const multipart = /multipart\/form-data/i.test(String(form.enctype || ""));
      const submitControls = Array.isArray(form.submitControls) ? form.submitControls : [];
      const hasCompatibleSubmit = submitControls.some((control: any) => !control?.formAction || control.formAction === form.action);
      const manualReason = method !== "POST" ? "Form uses GET; personal information must not be placed in a URL."
        : multipart || unsupported ? "This form includes an unsupported upload, disabled, read-only, or interactive field."
        : submitControls.length > 0 && !hasCompatibleSubmit ? "The form submit button overrides the approved form destination."
        : null;
      const fieldText = fields.map(field => field.label + " " + field.name + " " + (field.id || "")).join(" ").toLowerCase();
      const relevant = ["email","message","contact","name","company","organisation","organization","phone","address","subject","inquiry","enquiry","supplier","procurement","query","question","requirement","comments","comment","details","description","enquire","how can we help","project","quantity","product","feedback","tell us"].filter(term => fieldText.includes(term)).length;
      return { action: String(form.action), method, fields, manualReason, score: fields.length + relevant * 5 + (method === "POST" ? 4 : 0) };
    });
    candidates.sort((a: any, b: any) => Number(!!a.manualReason) - Number(!!b.manualReason) || b.score - a.score);
    const best = candidates[0];
    return best ? { action: best.action, method: best.method, fields: best.fields, manualReason: best.manualReason } : null;
  } catch { return null; }
}

// Common contact-page locations on the company's own domain. Trying these first sends the bot straight to the
// contact form instead of crawling the homepage and its links.
// Common inquiry-page locations, including locale and section prefixes. Each is tried in order on the company's own domain.
const CONTACT_SLUGS = ["contact", "contact-us", "contactus", "contact-us.html", "contact.html", "get-in-touch", "reach-us", "reach-out", "talk-to-us", "write-to-us", "message-us", "email-us",
  "enquiry", "enquiries", "inquiry", "inquiries", "request-a-quote", "request-quote", "request-info", "request-information", "get-a-quote", "get-quote", "quote", "quotes", "rfq",
  "sales", "sales-enquiry", "sales-contact", "supplier", "supplier-registration", "become-a-supplier", "become-a-partner", "become-a-distributor", "partners", "distributors",
  "customer-service", "customer-care", "support", "help", "connect", "book-a-demo", "book-a-call", "feedback", "send-message", "contact-sales"];
const CONTACT_PREFIXES = ["", "/en", "/about"];
const DIRECT_CONTACT_PATHS = CONTACT_PREFIXES.flatMap(prefix => CONTACT_SLUGS.map(slug => `${prefix}/${slug}`));

async function directContactPage(candidate: string, searchTitle: string, industry: "manufacturing" | "marine"): Promise<DiscoveredContact | null> {
  const origin = new URL(candidate).origin;
  const industrySignal = industry === "marine" ? MARINE_SIGNAL : MANUFACTURING_SIGNAL;
  // Fetch in small parallel batches so a site with many missing paths stays within the request time limit.
  // Results are still checked in priority order, so the most likely contact page wins.
  const pages: Array<{ url: string; html: string } | null> = [];
  for (let i = 0; i < DIRECT_CONTACT_PATHS.length; i += 8) {
    pages.push(...await Promise.all(DIRECT_CONTACT_PATHS.slice(i, i + 8).map(path => safeFetch(origin + path).catch(() => null))));
  }
  for (const page of pages) {
    if (!page || new URL(page.url).origin !== origin) continue;
    const form = inspectOfficialHtmlForm(page.html, page.url);
    if (!form || form.manualReason) continue;
    const text = stripTags(page.html).slice(0, 30000);
    const companyName = companyNameFrom(page.html);
    if (!companyName || ARTICLE_TITLE.test(companyName) || !industrySignal.test(searchTitle + " " + text)) continue;
    const hostLabel = new URL(origin).hostname.replace(/^www\./i, "").split(".")[0].replace(/[-_]/g, "").toLowerCase();
    const nameTokens = companyName.toLowerCase().split(/[^a-z0-9]+/).filter(word => word.length > 3 && !["company","group","limited","ltd","incorporated","corporation","industries"].includes(word));
    const domainNameMatch = nameTokens.some(token => hostLabel.includes(token));
    const organizationSchema = /"@type"\s*:\s*["'](Organization|Corporation|LocalBusiness|Manufacturer)["']/i.test(page.html);
    if (!domainNameMatch && !organizationSchema) continue;
    return { officialWebsite: origin, companyName, contactUrl: page.url, formAction: form.action, method: form.method, fields: form.fields,
      submissionMode: "direct", reason: "Contact form reached directly on the company domain; CAPTCHA challenges are handed to the human operator and then resumed." };
  }
  return null;
}

export async function discoverOfficialCompanyContact(candidateUrl: string, searchTitle: string, industry: "manufacturing" | "marine" = "manufacturing"): Promise<DiscoveredContact | null> {
  const candidate = marinePublicHttpsUrl(candidateUrl);
  if (!candidate || DIRECTORY_HOST.test(marineDomainOf(candidate)) || ARTICLE_TITLE.test(searchTitle) || isNonCompanyResult({ title: "", url: candidate })) return null;
  try {
    const direct = await directContactPage(candidate, searchTitle, industry);
    if (direct) return direct;
    const home = await safeFetch(candidate), origin = new URL(home.url).origin;
    const homeText = stripTags(home.html).slice(0, 30000), companyName = companyNameFrom(home.html);
    const pagePath = new URL(home.url).pathname.toLowerCase();
    if (/\/(news|blog|article|press|insights|resources|directory|database)(\/|$)/i.test(pagePath)) return null;
    const industrySignal = industry === "marine" ? MARINE_SIGNAL : MANUFACTURING_SIGNAL;
    if (!companyName || ARTICLE_TITLE.test(companyName) || !industrySignal.test(searchTitle + " " + homeText)) return null;
    const hostLabel = new URL(origin).hostname.replace(/^www\./i, "").split(".")[0].replace(/[-_]/g, "").toLowerCase();
    const nameTokens = companyName.toLowerCase().split(/[^a-z0-9]+/).filter(word => word.length > 3 && !["company","group","limited","ltd","incorporated","corporation","industries"].includes(word));
    const domainNameMatch = nameTokens.some(token => hostLabel.includes(token));
    const organizationSchema = /"@type"\s*:\s*["'](Organization|Corporation|LocalBusiness|Manufacturer)["']/i.test(home.html);
    if (!domainNameMatch && !organizationSchema) return null;
    const links = discoverLinks(home.html, home.url, origin);
    const pages = [home, ...(await Promise.all(links.slice(0, 5).map(url => safeFetch(url).catch(() => null)))).filter((item): item is NonNullable<typeof item> => !!item)];
    let fallbackStatic: { pageUrl: string; form: NonNullable<ReturnType<typeof inspectOfficialHtmlForm>> } | null = null;
    for (const page of pages) {
      const staticForm = inspectOfficialHtmlForm(page.html, page.url);
      if (!staticForm) continue;
      if (!staticForm.manualReason) {
        return { officialWebsite: origin, companyName, contactUrl: page.url, formAction: staticForm.action, method: staticForm.method, fields: staticForm.fields,
          submissionMode: "direct", reason: "Same-origin HTTPS POST form inspected; CAPTCHA challenges are handed to the human operator and then resumed." };
      }
      if (!fallbackStatic) fallbackStatic = { pageUrl: page.url, form: staticForm };
    }
    const dynamicPage = pages.length > 1 ? pages[1] : pages[0];
    const renderedForm = dynamicPage ? await inspectRenderedOfficialForm(dynamicPage.url) : null;
    if (renderedForm) {
      const reason = renderedForm.manualReason || (renderedForm.method !== "POST" ? "Form does not use POST submission" : null);
      return { officialWebsite: origin, companyName, contactUrl: dynamicPage.url, formAction: renderedForm.action, method: renderedForm.method, fields: renderedForm.fields,
        submissionMode: reason ? "manual" : "direct", reason: reason || "Rendered same-origin HTTPS POST form inspected; CAPTCHA challenges are handed to the human operator and then resumed." };
    }
    if (fallbackStatic) {
      return { officialWebsite: origin, companyName, contactUrl: fallbackStatic.pageUrl, formAction: fallbackStatic.form.action, method: fallbackStatic.form.method, fields: fallbackStatic.form.fields,
        submissionMode: "manual", reason: fallbackStatic.form.manualReason || "The official form requires an unsupported interaction." };
    }
    return { officialWebsite: origin, companyName, contactUrl: links[0] || null, formAction: null, method: null, fields: [],
      submissionMode: links.length ? "manual" : "no_form", reason: links.length ? "Official contact page found, but no compatible form was detected after rendered inspection." : "No public contact or supplier form was found." };
  } catch { return null; }
}
