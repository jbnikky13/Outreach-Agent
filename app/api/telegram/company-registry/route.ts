import { NextResponse } from "next/server";
import { requireWorkspaceAccess } from "../../../../lib/server/workspace-auth";
import { buildMarineContactDraft } from "../../../../lib/project-bezos/contact-form-draft";
import { discoverOfficialCompanyContact } from "../../../../lib/server/company-contact-discovery";
import { companyNameSimilarity, parseRegistryCsv, searchRegisteredCompanies, type RegistrySource } from "../../../../lib/server/company-registry-discovery";
import { cleanMarineText, marineDomainOf, marinePublicHttpsUrl } from "../../../../lib/server/marine-discovery";

export const runtime = "nodejs";
export const maxDuration = 60;

type RegistryRow = {
  id: string;
  source: string;
  jurisdiction_code: string;
  registration_number: string;
  company_name: string;
  company_status: string | null;
  company_type: string | null;
  registered_location: string | null;
  registry_url: string | null;
  attempts: number;
  cac_verified_at?: string | null;
  registry_verified_at?: string | null;
};

async function stats(supabase: any, workspaceId: string) {
  const { data, error } = await supabase.from("project_bezos_company_candidates")
    .select("status,rejection_reason").eq("workspace_id", workspaceId).limit(10000);
  if (error) throw new Error("Could not load registry queue statistics. Apply the Project Bezos registry migration first.");
  const counts: Record<string, number> = { candidates_found: 0, verified: 0, contact_forms_found: 0, drafts_created: 0, pending: 0, processing: 0, rejected: 0, failed: 0, no_contact_form: 0, awaiting_verification: 0 };
  const reasons: Record<string, number> = {};
  for (const row of data || []) {
    counts.candidates_found++;
    if (["verified","draft_created","contact_found","no_contact_form"].includes(row.status)) counts.verified++;
    if (["draft_created","contact_found"].includes(row.status)) counts.contact_forms_found++;
    if (row.status === "draft_created") counts.drafts_created++;
    if (["pending","processing","rejected","failed","no_contact_form","awaiting_verification"].includes(row.status)) counts[row.status]++;
    if (row.rejection_reason) reasons[row.rejection_reason] = (reasons[row.rejection_reason] || 0) + 1;
  }
  return {
    candidates_found: counts.candidates_found,
    verified: counts.verified,
    contact_forms_found: counts.contact_forms_found,
    drafts_created: counts.drafts_created,
    pending: counts.pending,
    processing: counts.processing,
    rejected: counts.rejected,
    failed: counts.failed,
    no_contact_form: counts.no_contact_form,
    awaiting_verification: counts.awaiting_verification,
    rejection_reasons: Object.entries(reasons).sort((a,b) => b[1]-a[1]).slice(0,8).map(([reason,count]) => ({ reason,count }))
  };
}

async function searchCompanyWeb(company: RegistryRow, sector: string, targetLocation: string) {
  const key = process.env.TAVILY_API_KEY?.trim();
  if (!key) throw new Error("Tavily is not configured. Add TAVILY_API_KEY to the server environment.");
  const query = `"${company.company_name}" "${company.registration_number}" official company website ${company.registered_location || targetLocation} ${sector} manufacturer supplier contact`;
  const response = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify({ query, search_depth: "advanced", max_results: 8, include_answer: false, include_raw_content: false }),
    cache: "no-store", signal: AbortSignal.timeout(16000)
  });
  if (!response.ok) {
    if (response.status === 429) throw new Error("Tavily rate limit reached.");
    throw new Error("Official website search failed with HTTP " + response.status + ".");
  }
  const payload = await response.json();
  return (Array.isArray(payload.results) ? payload.results : []).flatMap((item: any) => {
    const url = marinePublicHttpsUrl(item?.url);
    const title = cleanMarineText(item?.title, 500);
    if (!url || !title) return [];
    return [{ url, title, content: cleanMarineText(item?.content, 4000) }];
  });
}

async function saveVerifiedCompany(supabase: any, workspaceId: string, userId: string, candidate: RegistryRow, discovery: Awaited<ReturnType<typeof discoverOfficialCompanyContact>>, evidenceUrl: string, sector: string) {
  if (!discovery) return { companyId: null, draftCreated: false, contactFound: false };
  const domain = marineDomainOf(discovery.officialWebsite);
  if (!domain) return { companyId: null, draftCreated: false, contactFound: false };
  const { data: existing } = await supabase.from("company_research")
    .select("id,company_name,contact_channels,source_urls").eq("workspace_id", workspaceId).eq("normalized_domain", domain).maybeSingle();
  const contactChannels = {
    official_verified: true,
    official_website_verified: true,
    registry_source: candidate.source,
    registry_jurisdiction: candidate.jurisdiction_code,
    registry_number: candidate.registration_number,
    registry_status: candidate.company_status,
    registry_url: candidate.registry_url,
    official_contact_page: discovery.contactUrl,
    form_action: discovery.formAction,
    form_method: discovery.method,
    submission_mode: discovery.submissionMode,
    submission_reason: discovery.reason
  };
  let company = existing;
  if (!company) {
    const inserted = await supabase.from("company_research").insert({
      workspace_id: workspaceId,
      company_name: discovery.companyName,
      website: discovery.officialWebsite,
      normalized_domain: domain,
      industry: sector,
      headquarters: candidate.registered_location,
      description: "Official company website identity checked against registry candidate. Registration: " + candidate.registration_number,
      contact_page_url: discovery.contactUrl,
      source_urls: [candidate.registry_url, evidenceUrl, discovery.officialWebsite].filter(Boolean),
      contact_channels: contactChannels,
      research_query: "Registry candidate " + candidate.source + " " + candidate.registration_number,
      research_status: "needs_review",
      last_discovered_at: new Date().toISOString(),
      created_by: userId
    }).select("id,company_name").single();
    if (inserted.error || !inserted.data) throw new Error("Verified company could not be saved to the workspace.");
    company = inserted.data;
  } else {
    await supabase.from("company_research").update({
      contact_page_url: discovery.contactUrl || undefined,
      contact_channels: { ...(existing.contact_channels || {}), ...contactChannels },
      source_urls: [...new Set([...(existing.source_urls || []), candidate.registry_url, evidenceUrl, discovery.officialWebsite].filter(Boolean))],
      last_discovered_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    }).eq("id", existing.id).eq("workspace_id", workspaceId);
  }

  if (!discovery.contactUrl || !discovery.fields.length) {
    return { companyId: company.id, draftCreated: false, contactFound: !!discovery.contactUrl };
  }
  const { data: already } = await supabase.from("contact_form_tasks").select("id")
    .eq("workspace_id", workspaceId).eq("company_research_id", company.id).eq("form_url", discovery.contactUrl).maybeSingle();
  if (already?.id) return { companyId: company.id, draftCreated: false, contactFound: true };
  const { data: profile } = await supabase.from("company_profiles")
    .select("company_name,contact_person,contact_email,contact_phone,products_services,operating_regions,description,contact_country,contact_street_address,contact_city,contact_state,contact_zip_code,default_contact_message")
    .eq("workspace_id", workspaceId).maybeSingle();
  const facts = {
    businessName: profile?.company_name || "", contactName: profile?.contact_person || "",
    country: profile?.contact_country || "", streetAddress: profile?.contact_street_address || "",
    city: profile?.contact_city || "", state: profile?.contact_state || "", zipCode: profile?.contact_zip_code || "",
    email: profile?.contact_email || "", phone: profile?.contact_phone || "",
    inquiryMessage: typeof profile?.default_contact_message === "string" ? profile.default_contact_message : "",
    services: profile?.products_services || "", operatingArea: profile?.operating_regions || "",
    capabilityNotes: profile?.description || ""
  };
  const genericDraft = buildMarineContactDraft(discovery.companyName, facts);
  const generic = genericDraft.values;
  const proposedValues: Record<string,string> = {};
  const hints = discovery.fields.map(field => {
    const key = (field.name + " " + field.label).toLowerCase();
    let value = "";
    if (/e.?mail/.test(key)) value = facts.email;
    else if (/phone|mobile|telephone/.test(key)) value = facts.phone;
    else if (/country/.test(key)) value = facts.country;
    else if (/zip|postal/.test(key)) value = facts.zipCode;
    else if (/city|town/.test(key)) value = facts.city;
    else if (/state|province|county/.test(key)) value = facts.state;
    else if (/street|address|address.?line/.test(key)) value = facts.streetAddress;
    else if (/contact.?name|full.?name|first.?name|last.?name|your.?name|^name$/.test(key)) value = facts.contactName;
    else if (/company|organisation|organization|business.?name/.test(key)) value = facts.businessName;
    else if (/subject|title/.test(key)) value = genericDraft.subject;
    else if (/message|enquir|comment|description/.test(key)) value = generic.message;
    else if (/product|service|capabilit/.test(key)) value = facts.services;
    else if (/location|region/.test(key)) value = facts.operatingArea;
    proposedValues[field.name] = value || (field.required ? "[REVIEW AND COMPLETE THIS REQUIRED FIELD]" : "");
    return { field: field.label, valueKey: field.name, name: field.name, type: field.type, required: field.required, options: field.options || [], confidence: value ? "high" : "low" };
  });
  hints.push({ field: "__submission__", valueKey: "__submission__", confidence: "high", formAction: discovery.formAction, method: discovery.method, submissionMode: discovery.submissionMode, reason: discovery.reason } as any);
  const created = await supabase.from("contact_form_tasks").insert({
    workspace_id: workspaceId, company_research_id: company.id, form_url: discovery.contactUrl,
    purpose: "Company-specific contact-form draft generated from the inspected official form fields.",
    proposed_values: proposedValues, field_hints: hints, form_fields: discovery.fields,
    status: "needs_review", created_by: userId
  }).select("id").single();
  if (created.error) {
    if (created.error.code === "23505") return { companyId: company.id, draftCreated: false, contactFound: true };
    throw new Error("The verified company's contact-form draft could not be created.");
  }
  return { companyId: company.id, draftCreated: true, contactFound: true };
}

export async function GET(request: Request) {
  const access = await requireWorkspaceAccess(request);
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  try {
    const summary = await stats(access.context.supabase, access.context.workspaceId);
    const { data: reviewQueue } = await access.context.supabase.from("project_bezos_company_candidates").select("id,company_name,jurisdiction_code,registration_number,registered_location,registry_url,status").eq("workspace_id", access.context.workspaceId).eq("status", "awaiting_verification").order("created_at", { ascending: true }).limit(20);
    return NextResponse.json({ stats: summary, reviewQueue: reviewQueue || [] }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not load registry queue." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const access = await requireWorkspaceAccess(request, ["owner","admin","member"]);
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const { supabase, workspaceId, user } = access.context;
  try {
    const body = await request.json();
    const action = cleanMarineText(body?.action, 40);
    if (action === "registry_search") {
      const query = cleanMarineText(body?.query, 120);
      const source = (body?.source === "brreg" ? "brreg" : body?.source === "companies_house" ? "companies_house" : "gleif") as RegistrySource;
      const jurisdictionCode = source === "brreg" ? "no" : source === "companies_house" ? "gb" : "global";
      const page = Math.max(1, Math.min(1000, Number(body?.page) || 1));
      const found = await searchRegisteredCompanies({ query, source, page });
      const records = found.candidates.map(candidate => ({
        workspace_id: workspaceId, source: candidate.source, jurisdiction_code: candidate.jurisdictionCode,
        registration_number: candidate.registrationNumber, company_name: candidate.companyName,
        company_status: candidate.companyStatus, company_type: candidate.companyType,
        registered_location: candidate.registeredLocation, registry_url: candidate.registryUrl,
        created_by: user.id
      }));
      let queued = 0;
      if (records.length) {
        const inserted = await supabase.from("project_bezos_company_candidates")
          .upsert(records, { onConflict: "workspace_id,source,jurisdiction_code,registration_number", ignoreDuplicates: true }).select("id");
        if (inserted.error) throw new Error("Public registry records could not be queued. Apply the registry queue migrations first.");
        queued = inserted.data?.length || 0;
      }
      const summary = await stats(supabase, workspaceId);
      await supabase.from("audit_logs").insert({ workspace_id: workspaceId, actor_id: user.id,
        event_type: "project_bezos.registry_candidates_queued", entity_type: "project_bezos_company_candidate", entity_id: null,
        metadata: { source, jurisdictionCode, query, page, found: records.length, newlyQueued: queued } });
      return NextResponse.json({ query, sourceLabel: source === "gleif" ? "GLEIF" : source === "brreg" ? "Brønnøysund Register Centre" : "Companies House",
        jurisdictionCode, page: found.page, totalPages: found.totalPages, totalCount: found.totalCount,
        found: records.length, newlyQueued: queued, stats: summary });
    }
    if (action === "import_list") {
      const csv = typeof body?.csv === "string" ? body.csv : "";
      const jurisdictionCode = cleanMarineText(body?.jurisdictionCode || "unknown", 12).toLowerCase();
      const candidates = parseRegistryCsv(csv, jurisdictionCode);
      if (!candidates.length) throw new Error("No usable rows found. Include company_name and registration_number columns.");
      const records = candidates.map(candidate => ({
        workspace_id: workspaceId, source: "manual", jurisdiction_code: candidate.jurisdictionCode,
        registration_number: candidate.registrationNumber, company_name: candidate.companyName,
        company_status: candidate.companyStatus, company_type: candidate.companyType,
        registered_location: candidate.registeredLocation, registry_url: candidate.registryUrl, created_by: user.id
      }));
      const inserted = await supabase.from("project_bezos_company_candidates")
        .upsert(records, { onConflict: "workspace_id,source,jurisdiction_code,registration_number", ignoreDuplicates: true }).select("id");
      if (inserted.error) throw new Error("Imported candidates could not be queued. Apply the registry queue migrations first.");
      const summary = await stats(supabase, workspaceId);
      await supabase.from("audit_logs").insert({ workspace_id: workspaceId, actor_id: user.id,
        event_type: "project_bezos.registry_candidates_imported", entity_type: "project_bezos_company_candidate", entity_id: null,
        metadata: { source: "manual", jurisdictionCode, found: candidates.length, newlyQueued: inserted.data?.length || 0 } });
      return NextResponse.json({ sourceLabel: "user-provided CSV", found: candidates.length, newlyQueued: inserted.data?.length || 0, stats: summary });
    }
    if (action === "verify_registry") {
      const candidateId = cleanMarineText(body?.candidateId, 80);
      const verificationUrl = cleanMarineText(body?.verificationUrl, 1000);
      const reference = cleanMarineText(body?.registrationReference, 100);
      let host = ""; try { const parsed = new URL(verificationUrl); host = parsed.hostname.toLowerCase(); if (parsed.protocol !== "https:") host = ""; } catch {}
      if (!candidateId || !reference || !host) throw new Error("Enter the official registry result URL and the matching registration reference.");
      const { data: target } = await supabase.from("project_bezos_company_candidates").select("id,jurisdiction_code,registration_number").eq("id", candidateId).eq("workspace_id", workspaceId).eq("status", "awaiting_verification").maybeSingle();
      if (!target || target.registration_number !== reference) throw new Error("The reference must exactly match the queued registration number.");
      if (["ng","nga","nigeria"].includes(String(target.jurisdiction_code).toLowerCase()) && !["icrp.cac.gov.ng","cac.gov.ng","www.cac.gov.ng"].includes(host)) throw new Error("Nigerian candidates require evidence from the official CAC public-search domain.");
      const { data: updated, error } = await supabase.from("project_bezos_company_candidates").update({ registry_verified_at: new Date().toISOString(), cac_verified_at: ["ng","nga","nigeria"].includes(String(target.jurisdiction_code).toLowerCase()) ? new Date().toISOString() : null, cac_verification_url: verificationUrl, cac_registration_reference: reference, status: "pending", updated_at: new Date().toISOString(), rejection_reason: null }).eq("id", candidateId).eq("workspace_id", workspaceId).eq("status", "awaiting_verification").eq("registration_number", reference).select("id").maybeSingle();
      if (error || !updated) throw new Error("CAC verification could not be recorded. Confirm the reference matches the queued registration number.");
      return NextResponse.json({ verified: true, stats: await stats(supabase, workspaceId) });
    }
    if (action === "process_queue") {
      const sector = cleanMarineText(body?.sector, 180) || "manufacturing";
      const targetLocation = cleanMarineText(body?.location, 180) || "Nigeria";
      const requested = Math.max(1, Math.min(2, Number(body?.batchSize) || 2));
      const { data: pending, error: pendingError } = await supabase.from("project_bezos_company_candidates")
        .select("id,source,jurisdiction_code,registration_number,company_name,company_status,company_type,registered_location,registry_url,attempts,cac_verified_at,registry_verified_at")
        .eq("workspace_id", workspaceId).eq("status", "pending").order("created_at", { ascending: true }).limit(requested);
      if (pendingError) throw new Error("Could not read the candidate queue. Apply the registry queue migration first.");
      const processed: Array<{ company: string; outcome: string; reason?: string }> = [];
      for (const candidate of (pending || []) as RegistryRow[]) {
        const claim = await supabase.from("project_bezos_company_candidates")
          .update({ status: "processing", attempts: candidate.attempts + 1, updated_at: new Date().toISOString(), last_error: null })
          .eq("id", candidate.id).eq("workspace_id", workspaceId).eq("status", "pending")
          .select("id").maybeSingle();
        if (claim.error || !claim.data) continue;
        try {
          const needsRegistryReview = ["ng","nga","nigeria"].includes(candidate.jurisdiction_code.toLowerCase()) || candidate.source === "manual";
          if (needsRegistryReview && !candidate.registry_verified_at) {
            const reason = "Official registry verification is required before this candidate can enter the verified company list.";
            await supabase.from("project_bezos_company_candidates").update({ status: "awaiting_verification", rejection_reason: reason, updated_at: new Date().toISOString() }).eq("id", candidate.id).eq("workspace_id", workspaceId);
            processed.push({ company: candidate.company_name, outcome: "awaiting_verification", reason });
            continue;
          }
          if (candidate.company_status && /dissolved|inactive|struck off|liquidat|removed/i.test(candidate.company_status)) {
            const reason = "Registry record is not active: " + candidate.company_status;
            await supabase.from("project_bezos_company_candidates").update({ status: "rejected", rejection_reason: reason, processed_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", candidate.id).eq("workspace_id", workspaceId);
            processed.push({ company: candidate.company_name, outcome: "rejected", reason });
            continue;
          }
          const webResults = await searchCompanyWeb(candidate, sector, targetLocation);
          let accepted: { discovery: NonNullable<Awaited<ReturnType<typeof discoverOfficialCompanyContact>>>; evidenceUrl: string } | null = null;
          for (const result of webResults) {
            const discovery = await discoverOfficialCompanyContact(result.url, candidate.company_name + " " + result.title + " " + result.content + " " + sector);
            if (!discovery) continue;
            if (companyNameSimilarity(candidate.company_name, discovery.companyName) < 0.5) continue;
            accepted = { discovery, evidenceUrl: result.url };
            break;
          }
          if (!accepted) {
            const reason = webResults.length ? "No official company website passed company-identity verification." : "No company-specific official website was found in search results.";
            await supabase.from("project_bezos_company_candidates").update({ status: "rejected", rejection_reason: reason, processed_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", candidate.id).eq("workspace_id", workspaceId);
            processed.push({ company: candidate.company_name, outcome: "rejected", reason });
            continue;
          }
          const saved = await saveVerifiedCompany(supabase, workspaceId, user.id, candidate, accepted.discovery, accepted.evidenceUrl, sector);
          const outcome = saved.draftCreated ? "draft_created" : saved.contactFound ? "contact_found" : "no_contact_form";
          await supabase.from("project_bezos_company_candidates").update({
            status: outcome, official_website: accepted.discovery.officialWebsite,
            verification_evidence: { officialWebsite: accepted.discovery.officialWebsite, verifiedCompanyName: accepted.discovery.companyName, registryUrl: candidate.registry_url, searchEvidenceUrl: accepted.evidenceUrl, contactUrl: accepted.discovery.contactUrl, formFieldCount: accepted.discovery.fields.length, submissionMode: accepted.discovery.submissionMode, submissionReason: accepted.discovery.reason, companyResearchId: saved.companyId },
            rejection_reason: null, processed_at: new Date().toISOString(), updated_at: new Date().toISOString()
          }).eq("id", candidate.id).eq("workspace_id", workspaceId);
          processed.push({ company: candidate.company_name, outcome, ...(outcome === "no_contact_form" ? { reason: accepted.discovery.reason } : {}) });
        } catch (error) {
          const reason = error instanceof Error ? error.message : "Candidate processing failed.";
          await supabase.from("project_bezos_company_candidates").update({ status: "failed", last_error: reason, processed_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", candidate.id).eq("workspace_id", workspaceId);
          processed.push({ company: candidate.company_name, outcome: "failed", reason });
        }
      }
      const summary = await stats(supabase, workspaceId);
      return NextResponse.json({ processed, processedCount: processed.length, remaining: summary.pending, stats: summary });
    }
    if (action === "retry_failed") {
      const { data, error } = await supabase.from("project_bezos_company_candidates")
        .update({ status: "pending", last_error: null, processed_at: null, updated_at: new Date().toISOString() })
        .eq("workspace_id", workspaceId).eq("status", "failed").select("id");
      if (error) throw new Error("Could not requeue failed candidates.");
      return NextResponse.json({ requeued: data?.length || 0, stats: await stats(supabase, workspaceId) });
    }
    return NextResponse.json({ error: "Unknown registry action." }, { status: 400 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Registry discovery failed.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
