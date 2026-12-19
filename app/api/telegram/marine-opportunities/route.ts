import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { requireWorkspaceAccess } from "../../../../lib/server/workspace-auth";
import { buildMarineContactDraft } from "../../../../lib/project-bezos/contact-form-draft";
import { discoverOfficialCompanyContact } from "../../../../lib/server/company-contact-discovery";
import { buildCompanyDiscoveryQuery, buildCompanySearchQuery, isMarineIndustry, isNonCompanyResult, cleanMarineText as clean, filterIndividualCompanyResults, inferMarineContractType, marineContractStatuses, marineContractTypes, marineDomainOf as domainOf, marinePublicHttpsUrl as publicHttps } from "../../../../lib/server/marine-discovery";

export const runtime = "nodejs";
export const maxDuration = 60;

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return "{" + Object.keys(record).sort().map(key => JSON.stringify(key) + ":" + stableJson(record[key])).join(",") + "}";
  }
  return JSON.stringify(value) ?? "null";
}

function cleanMessage(value: unknown, max = 2000): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.replace(/\r\n?/g, "\n").trim();
  return normalized ? normalized.slice(0, max) : null;
}
type SearchResult = { title: string; url: string; content: string; score: number };
async function ensureContactDraft(supabase: any, workspaceId: string, userId: string, company: { id: string; company_name: string }, formUrl: string) {
  const { data: record } = await supabase.from("company_research")
    .select("website,industry").eq("id", company.id).eq("workspace_id", workspaceId).maybeSingle();
  const candidateUrl = publicHttps(record?.website || formUrl);
  if (!candidateUrl) return null;
  const industry = isMarineIndustry(record?.industry || "") ? "Marine services" : "Manufacturing";
  const discovered = await discoverOfficialCompanyContact(candidateUrl, company.company_name, industry === "Marine services" ? "marine" : "manufacturing");
  if (!discovered?.contactUrl || !discovered.fields.length) return null;
  const saved = await saveVerifiedDiscovery(
    supabase, workspaceId, userId,
    { title: company.company_name, url: candidateUrl, content: "Official company website re-inspected for its live contact form.", score: 0 },
    industry, discovered
  );
  if (saved?.contactForm) return saved.contactForm;
  const { data: existing } = await supabase.from("contact_form_tasks")
    .select("id,company_research_id,form_url,purpose,proposed_values,field_hints,status,created_at")
    .eq("workspace_id", workspaceId).eq("company_research_id", company.id)
    .eq("form_url", discovered.contactUrl).is("deleted_at", null).maybeSingle();
  return existing ?? null;
}
async function saveVerifiedDiscovery(supabase: any, workspaceId: string, userId: string, result: SearchResult, industry: string, discovered: Awaited<ReturnType<typeof discoverOfficialCompanyContact>>) {
  if (!discovered) return null;
  const domain = domainOf(discovered.officialWebsite);
  if (!domain) return null;
  let { data: company } = await supabase.from("company_research").select("id,company_name").eq("workspace_id", workspaceId).eq("normalized_domain", domain).maybeSingle();
  if (!company) {
    const inserted = await supabase.from("company_research").insert({
      workspace_id: workspaceId, company_name: discovered.companyName, website: discovered.officialWebsite,
      normalized_domain: domain, industry, description: result.content || "Official company website inspected and company identity verified.",
      contact_page_url: discovered.contactUrl, source_urls: [result.url, discovered.officialWebsite],
      contact_channels: { official_verified: true, official_contact_page: discovered.contactUrl, form_action: discovered.formAction, submission_mode: discovered.submissionMode, submission_reason: discovered.reason },
      research_query: "Verified " + industry + " company discovery", research_status: "needs_review", last_discovered_at: new Date().toISOString(), created_by: userId
    }).select("id,company_name").single();
    if (inserted.error || !inserted.data) return null;
    company = inserted.data;
  } else if (discovered.contactUrl) {
    await supabase.from("company_research").update({ deleted_at: null, updated_at: new Date().toISOString() })
      .eq("id", company.id).eq("workspace_id", workspaceId);

    await supabase.from("company_research").update({
      contact_page_url: discovered.contactUrl,
      contact_channels: { official_verified: true, official_contact_page: discovered.contactUrl, form_action: discovered.formAction, submission_mode: discovered.submissionMode, submission_reason: discovered.reason },
      updated_at: new Date().toISOString()
    }).eq("id", company.id).eq("workspace_id", workspaceId);
  }
  let contactForm = null;
  if (discovered.contactUrl && discovered.fields.length) {
    const { data: existing } = await supabase.from("contact_form_tasks").select("id").eq("workspace_id", workspaceId).eq("company_research_id", company.id).eq("form_url", discovered.contactUrl).is("deleted_at", null).maybeSingle();
    if (!existing?.id) {
      const { data: profile } = await supabase.from("company_profiles").select("company_name,contact_person,contact_email,contact_phone,operating_regions,description,contact_country,contact_street_address,contact_city,contact_state,contact_zip_code,default_contact_message").eq("workspace_id", workspaceId).maybeSingle();
      const facts = {
        businessName: profile?.company_name || "", contactName: profile?.contact_person || "", country: profile?.contact_country || "", streetAddress: profile?.contact_street_address || "", city: profile?.contact_city || "", state: profile?.contact_state || "", zipCode: profile?.contact_zip_code || "", email: profile?.contact_email || "", phone: profile?.contact_phone || "", inquiryMessage: cleanMessage(profile?.default_contact_message) || "", operatingArea: profile?.operating_regions || "", capabilityNotes: profile?.description || ""
      };
      const genericDraft = buildMarineContactDraft(discovered.companyName, facts);
      const generic = genericDraft.values;
      const values: Record<string,string> = {};
      const hints = discovered.fields.map(field => {
        const fieldKey = field.name || field.id || "";
        const key = (field.name + " " + field.id + " " + field.label + " " + (field.placeholder || "") + " " + (field.autocomplete || "")).toLowerCase();
        let value = "";
        const nameParts = facts.contactName.trim().split(/\s+/).filter(Boolean);
        if (/e.?mail/.test(key)) value = facts.email;
        else if (/phone|mobile|telephone/.test(key)) value = facts.phone;
        else if (/country/.test(key)) value = facts.country;
        else if (/zip|postal/.test(key)) value = facts.zipCode;
        else if (/city|town/.test(key)) value = facts.city;
        else if (/state|province|county/.test(key)) value = facts.state;
        else if (/street|address|address.?line/.test(key)) value = facts.streetAddress;
        else if (/first.?name|given.?name|prenom|prénom|vorname/.test(key)) value = nameParts[0] || facts.contactName;
        else if (/last.?name|surname|family.?name|nom.?de.?famille|nachname/.test(key)) value = nameParts.slice(1).join(" ") || facts.contactName;
        else if (/contact.?name|full.?name|your.?name|^name$|\bname\b|\bnom\b|\bnombre\b|\bnaam\b|\bnome\b/.test(key)) value = facts.contactName;
        else if (/company|organisation|organization|business.?name/.test(key)) value = facts.businessName;
        else if (/website|url/.test(key)) value = "";
        else if (/subject|title|sujet|objet|motif|reason|topic|object|betreff/.test(key)) {
          // Fill the subject whether or not the form marks it required; choose a listed option when the form offers one.
          const options = field.options || [];
          value = options.find(option => /supplier|procurement|vendor|cooperation/i.test(option))
            || options.find(option => /sales|business|general|other|autre/i.test(option))
            || genericDraft.subject;
        }
        else if (field.type === "select") value = "";
        else if (/message|enquir|comment|description/.test(key)) value = generic.message;
        else if (/location|region/.test(key)) value = facts.operatingArea;
        values[fieldKey] = value || (field.required ? "[REVIEW AND COMPLETE THIS REQUIRED FIELD]" : "");
        return { field: field.label, valueKey: fieldKey, name: field.name, id: field.id || "", type: field.type, required: field.required, options: field.options || [], confidence: value ? "high" : "low" };
      });
      hints.push({ field: "__submission__", valueKey: "__submission__", confidence: "high", formAction: discovered.formAction, method: discovered.method, submissionMode: discovered.submissionMode, reason: discovered.reason } as any);
      const created = await supabase.from("contact_form_tasks").insert({
        workspace_id: workspaceId, company_research_id: company.id, form_url: discovered.contactUrl,
        purpose: "Company-specific contact form draft generated from the inspected official form fields.",
        proposed_values: values, field_hints: hints, status: "needs_review", created_by: userId
      }).select("id,company_research_id,form_url,purpose,proposed_values,field_hints,status,created_at").single();
      if (!created.error) contactForm = created.data;
    }
  }
  return { id: company.id, companyName: discovered.companyName, website: discovered.officialWebsite, contactUrl: discovered.contactUrl, submissionMode: discovered.submissionMode, submissionReason: discovered.reason, formFieldCount: discovered.fields.length, contactForm };
}

async function tavilySearch(query: string): Promise<SearchResult[]> {
  const key = process.env.TAVILY_API_KEY?.trim();
  if (!key) throw new Error("Tavily is not configured. Add TAVILY_API_KEY to the server environment, then redeploy.");
  const response = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify({ query, search_depth: "advanced", max_results: 20, include_answer: false, include_raw_content: false }),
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
  const [companies, contracts, contactForms] = await Promise.all([
    supabase.from("company_research")
      .select("id,company_name,website,industry,headquarters,description,contact_email,contact_page_url,source_urls,research_status,research_query,contact_channels,created_at")
      .eq("workspace_id", workspaceId).is("deleted_at", null).order("created_at", { ascending: false }).limit(100),
    supabase.from("marine_contract_opportunities")
      .select("id,company_name,title,service_category,contract_type,location,summary,source_url,source_domain,published_at,deadline_at,status,qualification_notes,evidence,created_at")
      .eq("workspace_id", workspaceId).order("created_at", { ascending: false }).limit(100),
    supabase.from("contact_form_tasks")
      .select("id,company_research_id,form_url,purpose,proposed_values,field_hints,status,created_at")
      .eq("workspace_id", workspaceId).is("deleted_at", null).order("created_at", { ascending: false }).limit(100)
  ]);
  if (companies.error || contracts.error || contactForms.error) return NextResponse.json({ error: "Could not load the marine pipeline or contact-form drafts. Confirm the staging schema is ready." }, { status: 500 });
  return NextResponse.json({ companies: companies.data ?? [], contracts: contracts.data ?? [], contactForms: contactForms.data ?? [] }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const access = await requireWorkspaceAccess(request, ["owner", "admin", "member"]);
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const { supabase, workspaceId, user } = access.context;
  try {
    const body = await request.json();
    const action = clean(body?.action, 40);
    if (action === "remove_company") {
      const companyId = clean(body?.id, 64);
      if (!/^[0-9a-f-]{36}$/i.test(companyId)) return NextResponse.json({ error: "A valid prospect ID is required." }, { status: 400 });
      const { data: company } = await supabase.from("company_research")
        .select("id,company_name").eq("id", companyId).eq("workspace_id", workspaceId)
        .is("deleted_at", null).maybeSingle();
      if (!company) return NextResponse.json({ error: "This prospect was not found or has already been removed." }, { status: 404 });
      const { data: tasks, error: taskError } = await supabase.from("contact_form_tasks")
        .select("id").eq("workspace_id", workspaceId).eq("company_research_id", companyId);
      if (taskError) return NextResponse.json({ error: "Could not check this prospect's submission history." }, { status: 500 });
      const taskIds = (tasks || []).map((task: {id:string}) => task.id);
      if (taskIds.length) {
        const { data: active, error: activeError } = await supabase.from("company_form_submissions")
          .select("id").eq("workspace_id", workspaceId).in("contact_form_task_id", taskIds)
          .in("status", ["approved","queued","submitting"]);
        if (activeError) return NextResponse.json({ error: "Could not verify whether this prospect has an active submission." }, { status: 500 });
        if (active?.length) return NextResponse.json({ error: "This prospect has an approved or active submission. Cancel or resolve it before removing the prospect." }, { status: 409 });
      }
      const { data, error } = await supabase.from("company_research")
        .update({ deleted_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq("id", companyId).eq("workspace_id", workspaceId).is("deleted_at", null)
        .select("id").maybeSingle();
      if (error || !data) return NextResponse.json({ error: "Could not remove this prospect." }, { status: 500 });
      await supabase.from("audit_logs").insert({
        workspace_id: workspaceId, actor_id: user.id, event_type: "project_bezos.company_prospect_removed",
        entity_type: "company_research", entity_id: companyId, metadata: { soft_delete: true }
      });
      return NextResponse.json({ removed: true, id: companyId });
    }
    if (action === "search") {
      const mode = body?.mode === "contracts" ? "contracts" : "companies";
      const service = clean(body?.service, 180) || "All manufacturing sectors";
      const location = clean(body?.location, 180);
      if (!location) return NextResponse.json({ error: "Enter a target country or region before searching." }, { status: 400 });
      const marine = isMarineIndustry(service);
      const industry = marine ? "Marine services" : "Manufacturing";
      const count = Math.min(Math.max(Math.floor(Number(body?.count)) || 10, 1), 30);
      const query = marine && mode === "companies"
        ? buildCompanyDiscoveryQuery({ service, location, keywords: clean(body?.keywords, 500) })
        : buildCompanySearchQuery({ mode, service, location, keywords: clean(body?.keywords, 500) });
      const searchResults = (await tavilySearch(query)).filter(result => !isNonCompanyResult(result));
      if (mode === "contracts") {
        await supabase.from("audit_logs").insert({ workspace_id: workspaceId, actor_id: user.id, event_type: "project_bezos.marine_search", entity_type: "marine_contract_opportunity", entity_id: null, metadata: { mode, service, location, result_count: searchResults.length } });
        return NextResponse.json({ mode, query, results: searchResults, count: searchResults.length, source: "Tavily" });
      }
      const candidates = filterIndividualCompanyResults(searchResults).slice(0, Math.min(20, count * 3));
      const verified: (({ url: string; title: string; content: string; score: number } & NonNullable<Awaited<ReturnType<typeof saveVerifiedDiscovery>>>) | null)[] = [];
      for (let i = 0; i < candidates.length && verified.filter(Boolean).length < count; i += 4) {
        const batch = await Promise.all(candidates.slice(i, i + 4).map(async result => {
          const discovery = await discoverOfficialCompanyContact(result.url, result.title + " " + result.content, marine ? "marine" : "manufacturing");
          if (!discovery) return null;
          const saved = await saveVerifiedDiscovery(supabase, workspaceId, user.id, result, industry, discovery);
          return saved ? { ...result, ...saved } : null;
        }));
        verified.push(...batch);
      }
      const results = verified.filter((item): item is NonNullable<typeof item> => !!item).slice(0, count);
      const diagnostics = { searched: searchResults.length, candidates: candidates.length, verified: results.length, withContactForm: results.filter(item => item.contactForm).length, requested: count };
      await supabase.from("audit_logs").insert({ workspace_id: workspaceId, actor_id: user.id, event_type: "project_bezos.verified_company_search", entity_type: "company_research", entity_id: null, metadata: { mode, service, industry, location, requested: count, candidate_count: candidates.length, verified_count: results.length, drafts_created: results.filter(item => item.contactForm).length } });
      return NextResponse.json({ mode, query, results, count: results.length, diagnostics, source: "Tavily + industry-specific official-site verification", industry, note: "Only individual companies whose official websites passed verification are returned. Drafts are created automatically when an inspectable contact form is found." });
    }
    if (action === "verify_google_place") {
      // A Google Maps place becomes a prospect only after its own website passes official-site verification.
      const name = clean(body?.name, 240);
      const listedWebsite = publicHttps(body?.website);
      const address = clean(body?.address, 300);
      const category = clean(body?.category, 120);
      const sector = clean(body?.sector, 180) || "All manufacturing sectors";
      if (!name) return NextResponse.json({ error: "The Google Maps place is missing its name." }, { status: 400 });
      const marine = isMarineIndustry(sector);
      const industry = marine ? "Marine services" : "Manufacturing";
      // Maps often lists no website. Find the company's official site with a web search, then use the first site that has a compatible contact form.
      let candidateUrls: string[] = [];
      if (listedWebsite) candidateUrls = [listedWebsite];
      else {
        try {
          candidateUrls = (await tavilySearch([name, address, "official website contact"].filter(Boolean).join(" ")))
            .filter(result => !isNonCompanyResult(result)).map(result => result.url);
        } catch (cause) {
          return NextResponse.json({ error: cause instanceof Error ? cause.message : "Could not search for this company's website." }, { status: 502 });
        }
      }
      let discovery: Awaited<ReturnType<typeof discoverOfficialCompanyContact>> = null;
      let officialUrl = "";
      for (const url of [...new Set(candidateUrls)].slice(0, 5)) {
        const found = await discoverOfficialCompanyContact(url, [name, category, address].filter(Boolean).join(" "), marine ? "marine" : "manufacturing");
        if (found) { discovery = found; officialUrl = url; break; }
      }
      if (!discovery || !officialUrl) return NextResponse.json({ error: listedWebsite
        ? "No compatible contact form was found on this company's website, so no draft was created."
        : "No official website with a compatible contact form was found for this company, so no draft was created." }, { status: 422 });
      const website = officialUrl;
      const saved = await saveVerifiedDiscovery(supabase, workspaceId, user.id, { title: name, url: website, content: [category, address].filter(Boolean).join(" · "), score: 0 }, industry, discovery);
      if (!saved) return NextResponse.json({ error: "Could not save the verified company." }, { status: 500 });
      await supabase.from("audit_logs").insert({ workspace_id: workspaceId, actor_id: user.id, event_type: "project_bezos.google_place_verified", entity_type: "company_research", entity_id: saved.id, metadata: { source: "Google Places API (New)", domain: domainOf(website), form_fields: discovery.fields.length, draft_created: !!saved.contactForm } });
      return NextResponse.json({ result: { ...saved, title: name, url: website, content: [category, address].filter(Boolean).join(" · "), score: 0 } });
    }
    if (action === "prepare_contact_form") {
      const companyId = clean(body?.companyResearchId, 64);
      const formUrl = publicHttps(body?.formUrl);
      const purpose = clean(body?.purpose, 1000);
      if (!/^[0-9a-f-]{36}$/i.test(companyId) || !formUrl || !purpose) {
        return NextResponse.json({ error: "Select a saved company, provide its official HTTPS website or contact page, and describe the inquiry." }, { status: 400 });
      }
      const { data: company } = await supabase.from("company_research")
        .select("id,company_name,website,industry").eq("id", companyId).eq("workspace_id", workspaceId).maybeSingle();
      if (!company) return NextResponse.json({ error: "That company is not in your workspace prospect list." }, { status: 404 });
      const contactForm = await ensureContactDraft(supabase, workspaceId, user.id, company, formUrl);
      if (!contactForm) return NextResponse.json({
        error: "No inspectable official contact form was found. This company cannot be submitted automatically yet; no manual submission is requested."
      }, { status: 422 });
      await supabase.from("contact_form_tasks").update({ purpose, updated_at: new Date().toISOString() })
        .eq("id", contactForm.id).eq("workspace_id", workspaceId);
      const { data: updated } = await supabase.from("contact_form_tasks")
        .select("id,company_research_id,form_url,purpose,proposed_values,field_hints,status,created_at")
        .eq("id", contactForm.id).eq("workspace_id", workspaceId).maybeSingle();
      await supabase.from("audit_logs").insert({
        workspace_id: workspaceId, actor_id: user.id, event_type: "project_bezos.contact_form_draft_created",
        entity_type: "contact_form_task", entity_id: contactForm.id,
        metadata: { company_research_id: companyId, source: "rendered_official_form_inspection" }
      });
      return NextResponse.json({ contactForm: updated || contactForm });
    }
    if (action === "save_contract") {
      const companyName = clean(body?.companyName, 240);
      const title = clean(body?.title, 500);
      const sourceUrl = publicHttps(body?.sourceUrl);
      const service = clean(body?.service, 180) || "Manufacturing";
      if (!companyName || !title || !sourceUrl) return NextResponse.json({ error: "Company, opportunity title and public HTTPS source URL are required." }, { status: 400 });
      const kind = marineContractTypes.includes(body?.contractType) ? body.contractType : inferMarineContractType(title + " " + clean(body?.summary, 2000));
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
    return NextResponse.json({ error: "Unknown company pipeline action." }, { status: 400 });
  } catch (error) {
    console.error("Project Bezos marine search failed", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Marine search failed." }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const access = await requireWorkspaceAccess(request, ["owner", "admin", "member"]);
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const { supabase, workspaceId, user } = access.context;
  try {
    const body = await request.json();
    const formId = clean(body?.id, 64);
    if (!/^[0-9a-f-]{36}$/i.test(formId)) return NextResponse.json({ error: "A valid draft ID is required." }, { status: 400 });
    const { data: task } = await supabase.from("contact_form_tasks")
      .select("id,status").eq("id", formId).eq("workspace_id", workspaceId)
      .is("deleted_at", null).maybeSingle();
    if (!task) return NextResponse.json({ error: "This draft was not found or has already been deleted." }, { status: 404 });
    const { data: activeSubmissions, error: submissionError } = await supabase.from("company_form_submissions")
      .select("id,status").eq("workspace_id", workspaceId).eq("contact_form_task_id", formId)
      .in("status", ["approved", "queued", "submitting"]);
    if (submissionError) return NextResponse.json({ error: "Could not verify whether this draft has an active submission." }, { status: 500 });
    if (activeSubmissions?.length) return NextResponse.json({ error: "This draft has an approved or active submission. Cancel or resolve that workflow before deleting the draft." }, { status: 409 });
    await supabase.from("company_form_submissions").update({
      status: "cancelled", last_error_code: "DRAFT_DELETED",
      last_error_message: "The user deleted this draft before submission."
    }).eq("workspace_id", workspaceId).eq("contact_form_task_id", formId).eq("status", "pending_approval");
    const { data, error } = await supabase.from("contact_form_tasks")
      .update({ deleted_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq("id", formId).eq("workspace_id", workspaceId).is("deleted_at", null)
      .select("id").maybeSingle();
    if (error || !data) return NextResponse.json({ error: "Could not delete this draft." }, { status: 500 });
    await supabase.from("audit_logs").insert({
      workspace_id: workspaceId, actor_id: user.id, event_type: "project_bezos.contact_form_draft_deleted",
      entity_type: "contact_form_task", entity_id: formId, metadata: { soft_delete: true }
    });
    return NextResponse.json({ deleted: true, id: formId });
  } catch {
    return NextResponse.json({ error: "Could not delete this contact-form draft." }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const access = await requireWorkspaceAccess(request, ["owner", "admin", "member"]);
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const { supabase, workspaceId, user } = access.context;
  try {
    const body = await request.json();
    if (body?.action === "request_telegram_approval") {
      const formId = clean(body?.id, 64);
      if (!/^[0-9a-f-]{36}$/i.test(formId)) return NextResponse.json({ error: "A valid contact-form draft is required." }, { status: 400 });
      const { data: task } = await supabase.from("contact_form_tasks")
        .select("id,workspace_id,company_research_id,form_url,proposed_values,field_hints,status,company_research(company_name,website,contact_channels)")
        .eq("id", formId).eq("workspace_id", workspaceId).maybeSingle();
      if (!task) return NextResponse.json({ error: "This contact-form draft is not in your workspace." }, { status: 404 });
      if (!["needs_review","approved_for_manual_entry"].includes(task.status)) return NextResponse.json({ error: "Reopen and save the draft before requesting approval." }, { status: 409 });
      const company = Array.isArray(task.company_research) ? task.company_research[0] : task.company_research;
      const channels = company?.contact_channels || {};
      const rawValues = body?.proposedValues && typeof body.proposedValues === "object" && !Array.isArray(body.proposedValues) ? body.proposedValues : task.proposed_values || {};
      const proposedValues = Object.fromEntries(Object.entries(rawValues).slice(0, 40).map(([key,value]) => [clean(key,80), clean(value,3000) ?? ""]).filter(([key]) => key));
      const hints = Array.isArray(task.field_hints) ? task.field_hints : [];
      const submissionHint = hints.find((item: any) => item?.field === "__submission__" || item?.name === "__submission__") || {};
      const formActionUrl = publicHttps(submissionHint.formAction || channels.form_action);
      const officialVerified = channels.official_verified === true && !!company?.website;
      const direct = officialVerified && !!company?.website && new URL(task.form_url).origin === new URL(company.website).origin && submissionHint.submissionMode === "direct" &&
        submissionHint.method === "POST" && !!formActionUrl &&
        new URL(formActionUrl).origin === new URL(task.form_url).origin &&
        hints.some((item: any) => (item?.name || item?.id) && item.name !== "__submission__" && item?.type);
      const missingRequired = hints.filter((item: any) => item?.field !== "__submission__" && item?.required === true)
        .filter((item: any) => {
          const key = item?.valueKey || item?.name || item?.id;
          const value = key ? proposedValues[key] : "";
          return typeof value !== "string" || !value.trim() || /^\[REVIEW/i.test(value);
        });
      if (direct && missingRequired.length) {
        return NextResponse.json({
          error: "Complete the required contact-form fields before requesting approval: " + missingRequired.map((item: any) => item.field || item.name || item.id).slice(0, 6).join(", ")
        }, { status: 422 });
      }
      const snapshot = {
        companyName: clean(company?.company_name,240) || "Company",
        formUrl: task.form_url,
        formActionUrl,
        proposedValues,
        fieldHints: hints,
        submissionMode: direct ? "direct" : "manual"
      };
      const canonical = stableJson(snapshot);
      const draftSha256 = createHash("sha256").update(canonical).digest("hex");
      await supabase.from("company_form_submissions").update({
        status:"cancelled",last_error_code:"DRAFT_SUPERSEDED",
        last_error_message:"A newer draft was prepared; this approval button is no longer valid."
      }).eq("workspace_id",workspaceId).eq("contact_form_task_id",formId)
        .eq("status","pending_approval").neq("draft_sha256",draftSha256);
      const { data: existing } = await supabase.from("company_form_submissions")
        .select("id,status,draft_sha256").eq("workspace_id",workspaceId)
        .eq("contact_form_task_id",formId).eq("draft_sha256",draftSha256).maybeSingle();
      if (existing && existing.status !== "pending_approval") {
        return NextResponse.json({ error: "This exact draft already has a recorded approval or submission attempt. Edit the draft to create a new version; ambiguous attempts are never retried automatically." }, { status: 409 });
      }
      const { data: account } = await supabase.from("telegram_accounts")
        .select("telegram_chat_id").eq("workspace_id",workspaceId).eq("user_id",user.id).maybeSingle();
      if (!account?.telegram_chat_id) return NextResponse.json({ error: "Link your Telegram account before requesting Telegram approval." }, { status: 409 });
      let submission = existing;
      if (!submission) {
        const { count: versionCount } = await supabase.from("company_form_submissions").select("id",{count:"exact",head:true}).eq("workspace_id",workspaceId).eq("contact_form_task_id",formId);
        const { data: created, error: createError } = await supabase.from("company_form_submissions").insert({
          workspace_id:workspaceId, contact_form_task_id:formId, company_research_id:task.company_research_id,
          form_url:task.form_url, form_action_url:formActionUrl, draft_version:(versionCount||0)+1,
          draft_snapshot:snapshot, draft_sha256:draftSha256, status:direct ? "pending_approval" : "manual_required",
          idempotency_key:formId + ":" + draftSha256, created_by:user.id,
          last_error_code:direct ? null : "MANUAL_FORM_REQUIRED",
          last_error_message:direct ? null : "The official form was not verified as a compatible static POST form with a complete field map."
        }).select("id,status,draft_sha256").single();
        if (createError || !created) return NextResponse.json({ error: "Could not create the immutable submission record. Confirm the submission-tracking migration is applied to this environment." }, { status: 500 });
        submission = created;
      }
      await supabase.from("contact_form_tasks").update({ proposed_values:proposedValues, updated_at:new Date().toISOString() })
        .eq("id",formId).eq("workspace_id",workspaceId);
      const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
      if (!token) return NextResponse.json({ error: "Telegram bot delivery is not configured." }, { status: 503 });
      const valuesText = Object.entries(proposedValues).map(([key,value]) => key + ": " + (value || "(blank)")).join("\n");
      const chunks: string[] = [];
      let remaining = "PROJECT BEZOS · " + (direct ? "READY FOR APPROVAL" : "AUTOMATION NOT SUPPORTED") +
        "\nCompany: " + snapshot.companyName + "\nOfficial form: " + task.form_url +
        "\n\nAPPROVED DRAFT CONTENT\n" + valuesText;
      while (remaining.length > 3200) { chunks.push(remaining.slice(0,3200)); remaining = remaining.slice(3200); }
      chunks.push(remaining);
      for (let index=0; index<chunks.length; index++) {
        const final = index === chunks.length-1;
        const message = (chunks.length > 1 ? "DRAFT DETAILS " + (index+1) + "/" + chunks.length + "\n" : "") + chunks[index] +
          (final ? (direct ? "\n\nApprove & Submit authorizes this exact draft to this exact form. Editing it invalidates approval. A CAPTCHA pauses the same browser session for Live View verification and /resume; unsupported forms are blocked without manual submission." : "\n\nThis form is not compatible with automatic submission. No submission was made, and you will not be asked to submit it manually.") : "");
        const response = await fetch("https://api.telegram.org/bot" + token + "/sendMessage", {
          method:"POST", headers:{"content-type":"application/json"},
          body:JSON.stringify({chat_id:account.telegram_chat_id,text:message,disable_web_page_preview:true,
            ...(final && direct ? {reply_markup:{inline_keyboard:[[{text:"Approve & Submit",callback_data:"pbf:s:"+submission.id+":"+draftSha256.slice(0,12)}],[{text:"Cancel",callback_data:"pbf:c:"+submission.id+":"+draftSha256.slice(0,12)}]]}} : {})}),
          signal:AbortSignal.timeout(10000)
        });
        const result = await response.json().catch(()=>({}));
        if (!response.ok || result?.ok !== true) return NextResponse.json({ error:"Telegram could not deliver the review message." }, { status:502 });
      }
      await supabase.from("audit_logs").insert({workspace_id:workspaceId,actor_id:user.id,event_type:"project_bezos.form_submission_review_requested",entity_type:"company_form_submission",entity_id:submission.id,metadata:{draft_sha256:draftSha256,submission_mode:direct?"direct":"unsupported",channel:"telegram"}});
      return NextResponse.json({ submission:{id:submission.id,status:submission.status,draftSha256}, message:direct?"Sent the exact draft to Telegram for approval.":"This form is not eligible for automatic submission; no manual action was requested." });
    }
    if (body?.action === "update_contact_form") {
      const formId = clean(body?.id, 64);
      const status = clean(body?.status, 40);
      if (!/^[0-9a-f-]{36}$/i.test(formId) || !["needs_review", "approved_for_manual_entry", "submitted_by_user", "blocked", "cancelled"].includes(status)) {
        return NextResponse.json({ error: "A valid contact-form draft and review status are required." }, { status: 400 });
      }
      const rawValues = body?.proposedValues && typeof body.proposedValues === "object" && !Array.isArray(body.proposedValues) ? body.proposedValues : {};
      const proposedValues = Object.fromEntries(Object.entries(rawValues).slice(0, 30).map(([key, value]) => [
        clean(key, 80), clean(value, 5000)
      ]).filter(([key]) => key));
      const update: Record<string, unknown> = { status, proposed_values: proposedValues, updated_at: new Date().toISOString() };
      if (status === "approved_for_manual_entry") { update.approved_by = user.id; update.approved_at = new Date().toISOString(); }
      if (status === "submitted_by_user") { update.submitted_by = user.id; update.submitted_at = new Date().toISOString(); update.submission_note = clean(body?.submissionNote, 1000) || "User confirmed submission on the company website."; }
      let updateQuery = supabase.from("contact_form_tasks")
        .update(update)
        .eq("id", formId).eq("workspace_id", workspaceId);
      if (status === "submitted_by_user") updateQuery = updateQuery.eq("status", "approved_for_manual_entry");
      const { data, error } = await updateQuery.select("id,status,proposed_values").maybeSingle();
      if (error || !data) return NextResponse.json({ error: "Could not update the contact-form draft." }, { status: 500 });
      await supabase.from("company_form_submissions").update({status:"cancelled",last_error_code:"DRAFT_EDITED",last_error_message:"The draft changed after the approval request; fresh approval is required."}).eq("workspace_id",workspaceId).eq("contact_form_task_id",formId).eq("status","pending_approval");
      await supabase.from("audit_logs").insert({ workspace_id: workspaceId, actor_id: user.id, event_type: "project_bezos.contact_form_draft_updated", entity_type: "contact_form_task", entity_id: formId, metadata: { status } });
      return NextResponse.json({ contactForm: data });
    }
    const id = clean(body?.id, 64);
    const status = clean(body?.status, 40);
    const notes = clean(body?.qualificationNotes, 4000);
    if (!/^[0-9a-f-]{36}$/i.test(id) || !marineContractStatuses.includes(status as any)) {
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
