"use client";

import { ensureProjectBezosTelegramSession } from "./telegram-session";
import { useEffect, useState } from "react";

type SearchResult = { title: string; url: string; content: string; score: number };
type Company = { id: string; company_name: string; website: string | null; industry: string | null; headquarters: string | null; description: string | null; source_urls: string[]; research_status: string; created_at: string };
type Contract = { id: string; company_name: string; title: string; service_category: string; contract_type: string; location: string | null; summary: string | null; source_url: string; status: string; qualification_notes: string | null; created_at: string };

const services = [
  "Offshore support vessel charter", "Tugboats and barges", "Marine logistics and crew transfer",
  "Ship chandling and marine supplies", "Port and terminal support", "Vessel maintenance and repair",
  "Mooring and towing", "Diving and subsea support", "Marine equipment procurement",
  "Crew supply and manning", "Waste management and environmental services", "General marine support"
];
const statuses = ["new", "monitoring", "qualified", "not_qualified", "proposal_preparing", "submitted", "won", "lost", "closed"];
const statusLabel = (value: string) => value.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase());

export default function ProjectBezosMarinePage() {
  const [mode, setMode] = useState<"companies" | "contracts">("companies");
  const [service, setService] = useState("Offshore support vessel charter");
  const [location, setLocation] = useState("Nigeria and Gulf of Guinea");
  const [keywords, setKeywords] = useState("Port Harcourt, Rivers State, Lagos, Bonny, Onne");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [contracts, setContracts] = useState<Contract[]>([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [queryUsed, setQueryUsed] = useState("");
  const [companyNames, setCompanyNames] = useState<Record<string, string>>({});
  const [companyWebsites, setCompanyWebsites] = useState<Record<string, string>>({});
  const [contactPages, setContactPages] = useState<Record<string, string>>({});
  const [contractStatuses, setContractStatuses] = useState<Record<string, string>>({});
  const [contractNotes, setContractNotes] = useState<Record<string, string>>({});

  async function load() {
    const response = await fetch("/api/telegram/marine-opportunities", { cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not load the marine pipeline.");
    setCompanies(data.companies || []);
    setContracts(data.contracts || []);
  }

  useEffect(() => {
    ensureProjectBezosTelegramSession().then(load)
      .catch(cause => setError(cause instanceof Error ? cause.message : "Could not authenticate Project Bezos."));
  }, []);

  async function search() {
    setBusy("search"); setError(""); setNotice(""); setResults([]);
    try {
      const response = await fetch("/api/telegram/marine-opportunities", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "search", mode, service, location, keywords })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Search failed.");
      setResults(data.results || []); setQueryUsed(data.query || "");
      setNotice((data.count || 0) + " web results found. These are research leads, not confirmed contracts or verified company invitations.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Marine search failed."); }
    finally { setBusy(""); }
  }

  async function saveCompany(result: SearchResult) {
    const name = (companyNames[result.url] || result.title.split(/\s[|–—-]\s/)[0]).trim();
    setBusy("save:" + result.url); setError(""); setNotice("");
    try {
      const response = await fetch("/api/telegram/marine-opportunities", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save_company", companyName: name, website: companyWebsites[result.url] || "", sourceUrl: result.url, summary: result.content, industry: service, location, query: queryUsed, contactPageUrl: contactPages[result.url] || "" })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not save company.");
      await load(); setNotice(data.alreadySaved ? "This company is already in your prospect list." : "Company prospect saved for verification.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not save company."); }
    finally { setBusy(""); }
  }

  async function saveContract(result: SearchResult) {
    const name = (companyNames[result.url] || "").trim();
    if (!name) { setError("Enter the company or contracting authority name before saving this opportunity. Do not assume the publisher is the buyer."); return; }
    setBusy("save:" + result.url); setError(""); setNotice("");
    try {
      const response = await fetch("/api/telegram/marine-opportunities", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save_contract", companyName: name, title: result.title, sourceUrl: result.url, summary: result.content, service, location, query: queryUsed, sourceTitle: result.title })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not save contract lead.");
      await load(); setNotice("Contract lead saved as new. Confirm the buyer, deadline, scope and tender status before qualifying it.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not save contract lead."); }
    finally { setBusy(""); }
  }

  async function updateContract(item: Contract) {
    setBusy("status:" + item.id); setError(""); setNotice("");
    try {
      const response = await fetch("/api/telegram/marine-opportunities", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id, status: contractStatuses[item.id] || item.status, qualificationNotes: contractNotes[item.id] ?? item.qualification_notes ?? "" })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not update contract lead.");
      await load(); setNotice("Contract pipeline updated.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not update contract lead."); }
    finally { setBusy(""); }
  }

  return (
    <main className="tg-shell">
      <header className="tg-header">
        <div className="tg-brand"><div className="tg-mark">PB</div><div><b>PROJECT BEZOS</b><span>Marine contract intelligence</span></div></div>
        <span className="tg-note">Nigeria · Gulf of Guinea</span>
      </header>
      <section className="tg-welcome">
        <p className="tg-eyebrow">MARINE BUSINESS DEVELOPMENT</p>
        <h1>Find companies. Find contracts. Build your pipeline.</h1>
        <p>Discover marine clients, procurement channels, tenders and subcontracting leads. Save evidence, qualify opportunities and prepare a human-reviewed approach.</p>
      </section>
      {(error || notice) && <section className={error ? "tg-message tg-message-error" : "tg-message"} role={error ? "alert" : "status"}>{error || notice}<button onClick={() => { setError(""); setNotice(""); }} aria-label="Dismiss">×</button></section>}

      <section className="tg-panel">
        <div className="tg-panel-head"><h2>Marine opportunity search</h2></div>
        <div className="tg-tabs">
          <button type="button" className={mode === "companies" ? "active" : ""} onClick={() => { setMode("companies"); setResults([]); }}>Find companies</button>
          <button type="button" className={mode === "contracts" ? "active" : ""} onClick={() => { setMode("contracts"); setResults([]); }}>Find tenders & contracts</button>
        </div>
        <div className="tg-form">
          <label>Marine service category
            <select value={service} onChange={event => setService(event.target.value)}>
              {services.map(item => <option key={item} value={item}>{item}</option>)}
            </select>
          </label>
          <label>Target geography<input value={location} onChange={event => setLocation(event.target.value)} /></label>
          <label>Additional search terms<input value={keywords} onChange={event => setKeywords(event.target.value)} placeholder="Ports, operators, locations, vessel type…" /></label>
          <button className="tg-primary" type="button" disabled={!!busy || !service.trim() || !location.trim()} onClick={search}>{busy === "search" ? "Searching the web…" : mode === "companies" ? "Search marine companies" : "Search tenders and contracts"}</button>
        </div>
        <p className="tg-note">Search uses the server-side Tavily key. Search results are unverified. The app will not claim a tender is open unless the source page confirms it; check deadlines, buyer identity, scope and eligibility yourself.</p>
        {queryUsed && <details className="tg-note"><summary>Search query used</summary><p>{queryUsed}</p></details>}
        {results.map((result, index) => <article className="tg-result" key={result.url}>
          <div className="tg-result-head"><b>{result.title}</b><small>Relevance {Math.round(result.score * 100)}%</small></div>
          <p>{result.content || "No source excerpt supplied."}</p>
          <a href={result.url} target="_blank" rel="noreferrer">Open original source</a>
          {mode === "contracts" ? <label className="tg-field">Buyer / contracting company (verify from source)
            <input value={companyNames[result.url] ?? ""} onChange={event => setCompanyNames(old => ({ ...old, [result.url]: event.target.value }))} placeholder="Enter the company or authority name" />
          </label> : <>
            <label className="tg-field">Official company website (optional; enter only if confirmed)
              <input type="url" value={companyWebsites[result.url] ?? ""} onChange={event => setCompanyWebsites(old => ({ ...old, [result.url]: event.target.value }))} placeholder="https://company.com" />
            </label>
            <label className="tg-field">Supplier / procurement page (optional)
              <input type="url" value={contactPages[result.url] ?? ""} onChange={event => setContactPages(old => ({ ...old, [result.url]: event.target.value }))} placeholder="https://company.com/suppliers" />
            </label>
          </>}
          <button className="tg-small-action" type="button" disabled={!!busy} onClick={() => mode === "companies" ? saveCompany(result) : saveContract(result)}>
            {busy === "save:" + result.url ? "Saving…" : mode === "companies" ? "Save company prospect" : "Save contract lead"}
          </button>
        </article>)}
        {!results.length && <p className="tg-empty">Choose a service category and search. Results will appear here with their original source links.</p>}
      </section>

      <section className="tg-panel">
        <h2>Saved company prospects · {companies.length}</h2>
        <p className="tg-note">Companies are saved as prospects until their official identity, services, supplier portal and procurement contact are verified.</p>
        {companies.map(company => <article className="tg-pipeline-item" key={company.id}>
          <b>{company.company_name}</b><span>{company.industry || "Marine services"} · {company.headquarters || "Location not confirmed"} · {statusLabel(company.research_status)}</span>
          {company.description && <p>{company.description}</p>}
          {company.website && <a href={company.website} target="_blank" rel="noreferrer">Company website</a>}
          {(company.source_urls || []).map(url => <a key={url} href={url} target="_blank" rel="noreferrer">Research source</a>)}
        </article>)}
        {!companies.length && <p className="tg-empty">No companies saved yet.</p>}
      </section>

      <section className="tg-panel">
        <h2>Contract pipeline · {contracts.length}</h2>
        <p className="tg-note">Track each opportunity from discovery through qualification and proposal. A saved lead is not a confirmed contract award or invitation to bid.</p>
        {contracts.map(item => <article className="tg-pipeline-item" key={item.id}>
          <b>{item.title}</b><span>{item.company_name} · {item.service_category} · {statusLabel(item.contract_type)} · {item.location || "Location not supplied"}</span>
          {item.summary && <p>{item.summary}</p>}
          <a href={item.source_url} target="_blank" rel="noreferrer">Open evidence source</a>
          <label className="tg-field">Pipeline status
            <select value={contractStatuses[item.id] || item.status} onChange={event => setContractStatuses(old => ({ ...old, [item.id]: event.target.value }))}>
              {statuses.map(status => <option key={status} value={status}>{statusLabel(status)}</option>)}
            </select>
          </label>
          <label className="tg-field">Qualification notes<textarea rows={2} value={contractNotes[item.id] ?? item.qualification_notes ?? ""} onChange={event => setContractNotes(old => ({ ...old, [item.id]: event.target.value }))} placeholder="Scope fit, vendor requirements, deadline, budget, delivery capacity, risks…" /></label>
          <button className="tg-small-action" type="button" disabled={!!busy} onClick={() => updateContract(item)}>{busy === "status:" + item.id ? "Saving…" : "Save pipeline update"}</button>
        </article>)}
        {!contracts.length && <p className="tg-empty">No contract leads saved yet. Search tenders and save relevant source pages.</p>}
      </section>
      <footer className="tg-footer">Project Bezos · Research leads only · No automatic bids, emails or contract submissions.</footer>
    </main>
  );
}
