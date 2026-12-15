"use client";

import { useEffect, useState } from "react";

type Stats = {
  candidates_found: number;
  verified: number;
  contact_forms_found: number;
  drafts_created: number;
  pending: number;
  processing: number;
  rejected: number;
  failed: number;
  no_contact_form: number;
  rejection_reasons: { reason: string; count: number }[];
};

const emptyStats: Stats = {
  candidates_found: 0, verified: 0, contact_forms_found: 0, drafts_created: 0,
  pending: 0, processing: 0, rejected: 0, failed: 0, no_contact_form: 0, rejection_reasons: []
};

export default function RegistryDiscoveryPanel({ sector, location }: { sector: string; location: string }) {
  const [query, setQuery] = useState("manufacturing");
  const [jurisdictionCode, setJurisdictionCode] = useState("ng");
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState<number | null>(null);
  const [stats, setStats] = useState<Stats>(emptyStats);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function refreshStats() {
    const response = await fetch("/api/telegram/company-registry", { cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not load registry statistics.");
    setStats(data.stats || emptyStats);
  }

  useEffect(() => { refreshStats().catch(cause => setError(cause instanceof Error ? cause.message : "Could not load registry queue.")); }, []);

  async function run(action: "registry_search" | "process_queue" | "retry_failed", nextPage = page) {
    setBusy(action); setError(""); setMessage("");
    try {
      const response = await fetch("/api/telegram/company-registry", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action, query, jurisdictionCode, page: nextPage,
          sector, location, batchSize: 2
        })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Registry operation failed.");
      if (action === "registry_search") {
        setPage(nextPage);
        setTotalPages(data.totalPages ?? null);
        setMessage(`Registry returned ${data.found} records; ${data.newlyQueued} new candidates added to your queue.`);
      } else if (action === "process_queue") {
        const outcomes = (data.processed || []).reduce((counts: Record<string,number>, item: {outcome:string}) => {
          counts[item.outcome] = (counts[item.outcome] || 0) + 1; return counts;
        }, {});
        setMessage(`Processed ${data.processedCount} candidates: ${outcomes.draft_created || 0} drafts created, ${outcomes.contact_found || 0} contact pages found, ${outcomes.no_contact_form || 0} verified without a usable form, ${outcomes.rejected || 0} rejected, ${outcomes.failed || 0} failed. Run the next batch to continue.`);
      } else {
        setMessage(`${data.requeued || 0} failed candidates returned to the queue.`);
      }
      setStats(data.stats || await (async()=>{ const r=await fetch("/api/telegram/company-registry",{cache:"no-store"}); const j=await r.json(); return j.stats || emptyStats; })());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Registry operation failed.");
    } finally { setBusy(""); }
  }

  return <section className="tg-panel">
    <div className="tg-panel-head"><h2>Registered-company discovery</h2><span className="tg-note">Registry-first · contact-form focused</span></div>
    <p className="tg-note">Start with company registration records, then verify each company's own website, inspect its real contact or supplier form and create a separate editable draft. Registry records stay in the candidate queue until website verification passes. A verified company without a public form is counted separately, not treated as a completed contact-form lead.</p>
    <div className="tg-form">
      <label>Industry, company name or registration number<input value={query} onChange={event=>setQuery(event.target.value)} placeholder="e.g. manufacturing, company name or RC number"/></label>
      <label>Registry jurisdiction code<input value={jurisdictionCode} onChange={event=>setJurisdictionCode(event.target.value.toLowerCase())} placeholder="ng"/></label>
      <button className="tg-primary" type="button" disabled={!!busy || !query.trim()} onClick={()=>run("registry_search",1)}>{busy==="registry_search"?"Searching registry…":"Find registered companies"}</button>
      <div className="tg-actions">
        <button className="tg-small-action" type="button" disabled={!!busy || stats.pending===0} onClick={()=>run("process_queue")}>{busy==="process_queue"?"Processing candidates…":`Process next 2 candidates (${stats.pending} waiting)`}</button>
        <button className="tg-small-action" type="button" disabled={!!busy || stats.failed===0} onClick={()=>run("retry_failed")}>Retry failed ({stats.failed})</button>
      </div>
      {totalPages!==null&&<div className="tg-actions"><span className="tg-note">Registry page {page} of {totalPages}</span><button className="tg-small-action" type="button" disabled={!!busy || page>=totalPages} onClick={()=>run("registry_search",page+1)}>Load next 100 records</button></div>}
    </div>
    {(error||message)&&<div className={error?"tg-message tg-message-error":"tg-message"} role={error?"alert":"status"}>{error||message}</div>}
    <div className="pb-registry-stats">
      <div><b>{stats.candidates_found}</b><span>Candidates found</span></div>
      <div><b>{stats.verified}</b><span>Companies verified</span></div>
      <div><b>{stats.contact_forms_found}</b><span>Contact forms found</span></div>
      <div><b>{stats.drafts_created}</b><span>Drafts created</span></div>
    </div>
    <div className="tg-note">Queue: {stats.pending} waiting · {stats.processing} processing · {stats.rejected} rejected · {stats.no_contact_form} verified without a form · {stats.failed} failed.</div>
    {!!stats.rejection_reasons.length&&<details className="tg-note"><summary>Why candidates were rejected</summary><ul>{stats.rejection_reasons.map(item=><li key={item.reason}>{item.reason} ({item.count})</li>)}</ul></details>}
    <p className="tg-note">Source: OpenCorporates registry API. It requires the server-side OPENCORPORATES_API_TOKEN. Nigeria's CAC VAS is a separate CAC-backed verification service and is not claimed as connected unless its credentials and approved endpoint are configured. Website verification is a separate step from registry matching.</p>
    <style jsx>{".pb-registry-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin:14px 0}.pb-registry-stats>div{padding:12px 8px;border:1px solid var(--tg-theme-hint-color,#777);border-radius:10px;min-width:0}.pb-registry-stats b{display:block;font-size:1.35rem}.pb-registry-stats span{display:block;font-size:.75rem;opacity:.8}@media(max-width:520px){.pb-registry-stats{grid-template-columns:repeat(2,minmax(0,1fr))}}"} </style>
  </section>;
}
