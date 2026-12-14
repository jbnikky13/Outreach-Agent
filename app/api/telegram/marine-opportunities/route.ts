import { NextResponse } from "next/server";
import { requireWorkspaceAccess } from "../../../../lib/server/workspace-auth";

export const runtime = "nodejs";

type SearchResult = { title: string; url: string; content: string; score: number };
const allowedContractTypes = ["tender", "rfq", "eoi", "vendor_registration", "subcontract", "partnership", "direct_outreach", "unknown"] as const;
const allowedStatuses = ["new", "monitoring", "qualified", "not_qualified", "proposal_preparing", "submitted", "won", "lost", "closed"] as const;

function clean(value: unknown, max = 2000): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}
function publicHttps(value: unknown): string | null {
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
function domainOf(value: string): string {
  try { return new URL(value).hostname.replace(/^www\./, "").toLowerCase(); } catch { return ""; }
}
function inferredContractType(text: string): typeof allowedContractTypes[number] {
  if (/request for quotation|\brfq\b|quote request/i.test(text)) return "rfq";
  if (/expression of interest|\beoi\b/i.test(text)) return "eoi";
  if (/vendor registration|supplier registration|prequalification/i.test(text)) return "vendor_registration";
  if (/subcontract/i.test(text)) return "subcontract";
  if (/partnership|joint venture/i.test(text)) return "partnership";
  if (/tender|invitation to bid|bid submission|procurement notice/i.test(text)) return "tender";
  return "unknown";
}

async function tavilySearch(query: string): Promise<SearchResult[]> {
  const key = process.env.TAVILY_API_KEY?.trim();
  if (!key) throw new Error("Tavily is not configured. Add TAVILY_API_KEY to the server environment, then redeploy.");
  const response = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify({ query, search_depth: "basic", max_results: 12, include_answer: false, include_raw_content: false }),
    cache: "no-store",
    signal: AbortSignal.timeout(25000)
  });
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) throw new Error("Tavily rejected the server key. Check TAVILY_API_KEY in the deployment environment.");
    if (response.status === 429) throw new Error("Tavily search quota or rate limit reached. Try again later.");
    throw new Error("Tavily search failed with HTTP " + response.status + ".");
  }
  const payload = await response.json();
  return (Array.isArray(payload.results) ? payload.results : []).flatMap((item: any) => {
    const url = publicHttps(item?.url);
    const title = clean(item?.title, 500);
    if (!url || !title) return [];
    return [{ title, url, content: clean(item?.content, 5000), score: Number.isFinite(item?.score) ? item.score : 0 }];
  });
}

export async function GET(request: Request) {
  const access = await requireWorkspaceAccess(request);
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const { supabase, workspaceId } = access.context;
  const url = new URL(request.url);
  const [companies, contracts] = await Promise.all([
    supabase.from("company_research")
      .select("id,company_name,website,industry,headquarters,description,contact_email,contact_page_url,source_urls,research_status,research_query,created_at")
      .eq("workspace_id", workspaceId).order("created_at", { ascending: false }).limit(100),
    supabase.from("marine_contract_opportunities")
      .select("id,company_name,title,service_category,contract_type,location,summary,source_url,source_domain,published_at,deadline_at,status,qualification_notes,evidence,created_at")
      .eq("workspace_id", workspaceId).order("created_at", { ascending: false }).limit(100)
  ]);
  if (companies.error || contracts.error) return NextResponse.json({ error: "Could not load the marine pipeline. Confirm the marine contract migration has been applied." }, { status: 500 });
  return NextResponse.json({ companies: companies.data ?? [], contracts: contracts.data ?? [] }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const access = await requireWorkspaceAccess(request, ["owner", "admin", "member"]);
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const { supabase, workspaceId, user } = access.context;
  try {
    const body = await request.json();
    const action = clean(body?.action, 40);
    if (action === "search") {
      const mode = body?.mode === "contracts" ? "contracts" : "companies";
      const service = clean(body?.service, 180) || "marine support services";
      const location = clean(body?.location, 180) || "Nigeria and Gulf of Guinea";
      const extra = clean(body?.keywords, 500);
      const query = mode === "contracts"
        ? `Find current or recently announced marine services procurement opportunities in ${location}: ${service}. Prioritize official operator, port authority, NipeX, government procurement, EPC and company supplier portals. Search for tenders, RFQs, EOIs, vendor registration, vessel charter, offshore support, marine logistics and subcontracting. ${extra}. Return source pages, not generic advice.`
        : `Identify companies operating in ${location} that procure, subcontract or partner for ${service}. Prioritize oil and gas operators, offshore EPC contractors, vessel owners/operators, ports, terminals, shipyards and marine logistics firms. Find official websites, supplier/vendor registration pages and procurement contact pages. ${extra}. Return company-specific source pages.`;
      const results = await tavilySearch(query);
      await supabase.from("audit_logs").insert({
        workspace_id: workspaceId, actor_id: user.id, event_type: "project_bezos.marine_search",
        entity_type: mode === "contracts" ? "marine_contract_opportunity" : "company_research",
        entity_id: null, metadata: { mode, service, location, result_count: results.length }
      });
      return NextResponse.json({ mode, query, results, count: results.length, source: "Tavily", note: "Search results are leads, not confirmed open contracts or verified procurement invitations. Open the source and confirm details before qualifying." });
    }
    if (action === "save_company") {
      const name = clean(body?.companyName, 240);
      const website = publicHttps(body?.website);
      const sourceUrl = publicHttps(body?.sourceUrl);
      if (!name || !sourceUrl) return NextResponse.json({ error: "A company name and public HTTPS source URL are required." }, { status: 400 });
      const domain = domainOf(website || sourceUrl);
      const { data: existing } = await supabase.from("company_research").select("id")
        .eq("workspace_id", workspaceId).eq("normalized_domain", domain).maybeSingle();
      if (existing?.id) return NextResponse.json({ company: existing, alreadySaved: true });
      const { data, error } = await supabase.from("company_research").insert({
        workspace_id: workspaceId, company_name: name, website: website || null,
        normalized_domain: domain || null, industry: clean(body?.industry, 180) || "Marine services",
        headquarters: clean(body?.location, 180) || null, description: clean(body?.summary, 5000) || null,
        source_urls: [sourceUrl], research_query: clean(body?.query, 1000) || null,
        contact_channels: { procurement_page: publicHttps(body?.contactPageUrl) || null },
        research_status: "needs_review", last_discovered_at: new Date().toISOString(), created_by: user.id
      }).select("id,company_name,website,industry,headquarters,description,source_urls,research_status").single();
      if (error || !data) return NextResponse.json({ error: "Could not save this company prospect." }, { status: 500 });
      await supabase.from("audit_logs").insert({ workspace_id: workspaceId, actor_id: user.id, event_type: "project_bezos.marine_company_saved", entity_type: "company_research", entity_id: data.id, metadata: { domain } });
      return NextResponse.json({ company: data, alreadySaved: false });
    }
    if (action === "save_contract") {
      const companyName = clean(body?.companyName, 240);
      const title = clean(body?.title, 500);
      const sourceUrl = publicHttps(body?.sourceUrl);
      const service = clean(body?.service, 180) || "Marine services";
      if (!companyName || !title || !sourceUrl) return NextResponse.json({ error: "Company, opportunity title and public HTTPS source URL are required." }, { status: 400 });
      const kind = allowedContractTypes.includes(body?.contractType) ? body.contractType : inferredContractType(title + " " + clean(body?.summary, 2000));
      const { data, error } = await supabase.from("marine_contract_opportunities").upsert({
        workspace_id: workspaceId, company_name: companyName, title, source_url: sourceUrl,
        source_domain: domainOf(sourceUrl), service_category: service, contract_type: kind,
        location: clean(body?.location, 180) || null, summary: clean(body?.summary, 5000) || null,
        evidence: { search_query: clean(body?.query, 1000), source_title: clean(body?.sourceTitle, 500) },
        created_by: user.id
      }, { onConflict: "workspace_id,source_url" })
        .select("id,company_name,title,service_category,contract_type,source_url,status").single();
      if (error || !data) return NextResponse.json({ error: "Could not save this contract lead. Confirm the marine contract migration has been applied." }, { status: 500 });
      await supabase.from("audit_logs").insert({ workspace_id: workspaceId, actor_id: user.id, event_type: "project_bezos.marine_contract_saved", entity_type: "marine_contract_opportunity", entity_id: data.id, metadata: { contract_type: kind } });
      return NextResponse.json({ contract: data });
    }
    return NextResponse.json({ error: "Unknown marine pipeline action." }, { status: 400 });
  } catch (error) {
    console.error("Project Bezos marine search failed", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Marine search failed." }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const access = await requireWorkspaceAccess(request, ["owner", "admin", "member"]);
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const { supabase, workspaceId, user } = access.context;
  try {
    const body = await request.json();
    const id = clean(body?.id, 64);
    const status = clean(body?.status, 40);
    const notes = clean(body?.qualificationNotes, 4000);
    if (!/^[0-9a-f-]{36}$/i.test(id) || !allowedStatuses.includes(status as any)) {
      return NextResponse.json({ error: "A valid contract lead and status are required." }, { status: 400 });
    }
    const { data, error } = await supabase.from("marine_contract_opportunities")
      .update({ status, qualification_notes: notes, updated_at: new Date().toISOString() })
      .eq("id", id).eq("workspace_id", workspaceId)
      .select("id,status,qualification_notes").maybeSingle();
    if (error || !data) return NextResponse.json({ error: "Could not update this contract lead." }, { status: 500 });
    await supabase.from("audit_logs").insert({ workspace_id: workspaceId, actor_id: user.id, event_type: "project_bezos.marine_contract_status_changed", entity_type: "marine_contract_opportunity", entity_id: id, metadata: { status } });
    return NextResponse.json({ contract: data });
  } catch {
    return NextResponse.json({ error: "Could not update the marine contract lead." }, { status: 500 });
  }
}
