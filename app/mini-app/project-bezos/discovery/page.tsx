"use client";

import { ensureProjectBezosTelegramSession } from "../telegram-session";

import { useEffect, useState } from "react";

type Batch = { id: string; region: string; country_name: string; industry: string; status: string; sample_limit: number };
type Profile = { id: string; name: string; sender_email: string; is_default: boolean };
type Company = { id: string; company_name: string; website: string | null; headquarters: string | null; contact_page_url: string | null; geo_target_batch_id: string | null };
type FormField = { name?: string; id?: string; type?: string; label?: string; required?: boolean; suggestedValue?: string; confidence?: string };
type Task = { id: string; form_url: string; status: string; form_fields: FormField[]; approved_values: Record<string, unknown> | null; proposed_values: Record<string, unknown> | null };

function fieldKey(field: FormField, index: number) {
  return field.name || field.id || "field_" + index;
}

export default function ProjectBezosDiscoveryPage() {
  const [batches, setBatches] = useState<Batch[]>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [profileId, setProfileId] = useState("");
  const [editedValues, setEditedValues] = useState<Record<string, Record<string, string>>>({});
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function load() {
    const responses = await Promise.all([
      fetch("/api/telegram/geo-batches", { cache: "no-store" }),
      fetch("/api/telegram/contact-profiles", { cache: "no-store" }),
      fetch("/api/telegram/companies", { cache: "no-store" }),
      fetch("/api/telegram/contact-form-review", { cache: "no-store" })
    ]);
    const data = await Promise.all(responses.map(response => response.json()));
    const bad = responses.findIndex(response => !response.ok);
    if (bad >= 0) throw new Error(data[bad].error || "Could not load discovery workspace.");
    setBatches(data[0].batches || []);
    setProfiles(data[1].profiles || []);
    setCompanies(data[2].companies || []);
    setTasks(data[3].tasks || []);
    if (!profileId && data[1].profiles?.length) {
      setProfileId(data[1].profiles.find((profile: Profile) => profile.is_default)?.id || data[1].profiles[0].id);
    }
  }

  useEffect(() => {
    ensureProjectBezosTelegramSession()
      .then(() => load())
      .catch(cause => setError(cause instanceof Error ? cause.message : "Could not authenticate or load discovery."));
  }, []);

  function valueFor(task: Task, field: FormField, index: number) {
    const key = fieldKey(field, index);
    const local = editedValues[task.id];
    if (local && Object.prototype.hasOwnProperty.call(local, key)) return local[key];
    const saved = task.approved_values || task.proposed_values || {};
    const value = saved[key];
    return typeof value === "string" ? value : field.suggestedValue || "";
  }

  async function copyValue(value: string) {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard access is unavailable in this browser.");
      await navigator.clipboard.writeText(value);
      setNotice("Copied to clipboard.");
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not copy to clipboard.");
    }
  }

  async function discover(batch: Batch) {
    setBusy(batch.id); setError(""); setNotice("");
    try {
      let response: Response;
      try {
        response = await fetch("/api/telegram/geo-batches/" + batch.id + "/discover", {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store"
        });
      } catch (cause) {
        const detail = cause instanceof Error ? cause.message : "Network request failed.";
        throw new Error("The Mini App could not reach the Project Bezos discovery API. " + detail);
      }
      let data: any;
      try {
        data = await response.json();
      } catch {
        throw new Error("The Project Bezos API returned a non-JSON response (HTTP " + response.status + "). Check the deployment and server logs.");
      }
      if (!response.ok) {
        const reference = typeof data.requestId === "string" ? " Reference: " + data.requestId + "." : "";
        throw new Error((data.error || "Discovery failed.") + reference);
      }
      await load();
      const provider = typeof data.searchProvider === "string" ? data.searchProvider : "unknown";
      const attempted = Array.isArray(data.attemptedProviders) ? data.attemptedProviders.filter((value: unknown): value is string => typeof value === "string") : [];
      setNotice("Found and saved " + data.count + " businesses for " + batch.region + ". Search provider: " + provider + (attempted.length ? " (attempted: " + attempted.join(" → ") + ")." : ".") + (data.requestId ? " Reference: " + data.requestId : ""));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Discovery failed");
    } finally { setBusy(""); }
  }

  async function preview(company: Company) {
    if (!profileId) { setError("Create a sender profile first."); return; }
    setBusy(company.id); setError(""); setNotice("");
    try {
      const response = await fetch("/api/telegram/contact-form-review", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "preview", companyId: company.id, profileId })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Preview failed");
      await load();
      setNotice("Preview created. Edit and verify every suggested value before approval.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Preview failed");
    } finally { setBusy(""); }
  }

  async function approve(task: Task) {
    if (!window.confirm("Approve these reviewed values for manual entry only? No website form will be submitted.")) return;
    const values: Record<string, string> = {};
    (task.form_fields || []).forEach((field, index) => { values[fieldKey(field, index)] = valueFor(task, field, index); });
    setBusy(task.id); setError(""); setNotice("");
    try {
      const response = await fetch("/api/telegram/contact-form-review", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "approve", taskId: task.id, values })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Approval failed");
      await load();
      setNotice("Reviewed values saved. Approved for manual entry only; no website form was submitted.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Approval failed");
    } finally { setBusy(""); }
  }

  return (
    <main className="tg-shell">
      <header className="tg-header">
        <div className="tg-brand"><div className="tg-mark">PB</div><div><b>PROJECT BEZOS</b><span>Discovery and review</span></div></div>
        <a href="/mini-app/project-bezos">Back to profiles and targeting</a>
      </header>
      <section className="tg-welcome"><p className="tg-eyebrow">BUSINESS RESEARCH</p><h1>Discover. Review. Prepare.</h1><p>Run bounded regional searches, inspect public contact pages and prepare review-only form previews.</p></section>
      {(error || notice) && <section className={error ? "tg-message tg-message-error" : "tg-message"} role={error ? "alert" : "status"}>{error || notice}</section>}
      <section className="tg-panel">
        <h2>Geographic batches</h2>
        <p className="tg-note">Business discovery uses Tavily through its official Node.js SDK. If configured, Serper is the optional secondary provider. Unstable DuckDuckGo HTML scraping is disabled. Results are unverified leads and must be reviewed.</p>
        {batches.map(batch => <div className="tg-list-row" key={batch.id}>
          <div><b>{batch.industry} · {batch.region}, {batch.country_name}</b><span>Limit {batch.sample_limit} · {batch.status}</span></div>
          <button className="tg-small-action" disabled={!!busy || batch.status === "researching"} onClick={() => discover(batch)}>{busy === batch.id ? "Searching…" : "Discover businesses"}</button>
        </div>)}
        {!batches.length && <p className="tg-empty">Create a geographic batch on the previous screen first.</p>}
      </section>
      <section className="tg-panel">
        <h2>Business results</h2>
        <label>Sender profile<select value={profileId} onChange={event => setProfileId(event.target.value)}><option value="">Choose profile</option>{profiles.map(profile => <option key={profile.id} value={profile.id}>{profile.name} · {profile.sender_email}</option>)}</select></label>
        {companies.map(company => <div className="tg-list-row" key={company.id}>
          <div><b>{company.company_name}</b><span>{company.headquarters || "Location not confirmed"} · {company.contact_page_url ? "Contact form page detected" : "No form detected"} · {company.website}</span></div>
          <div className="tg-actions">{company.website && <a href={company.website} target="_blank" rel="noreferrer">Website</a>}{company.contact_page_url && <button className="tg-small-action" disabled={!!busy} onClick={() => preview(company)}>{busy === company.id ? "Preparing…" : "Prepare form preview"}</button>}</div>
        </div>)}
        {!companies.length && <p className="tg-empty">No results yet.</p>}
      </section>
      <section className="tg-panel">
        <h2>Form review queue</h2>
        <p className="tg-note">Edit suggested values before approval. Copy controls only copy text to your clipboard. Approval records values for manual entry; it never submits a website form.</p>
        {tasks.map(task => {
          const allValues = (task.form_fields || []).map((field, index) => fieldKey(field, index) + ": " + valueFor(task, field, index)).join("\n");
          return <div className="tg-list-row" key={task.id}>
            <div className="tg-review-task">
              <b>{task.form_url}</b><span>{task.status}</span>
              {(task.form_fields || []).map((field, index) => {
                const key = fieldKey(field, index);
                const value = valueFor(task, field, index);
                return <div key={key} className="tg-review-field">
                  <label>{field.label || field.name || field.id || "Form field"}{field.required ? " · required" : ""}
                    <textarea rows={2} value={value} disabled={task.status !== "needs_review"} onChange={event => setEditedValues(previous => ({ ...previous, [task.id]: { ...(previous[task.id] || {}), [key]: event.target.value } }))} />
                  </label>
                  <span>{field.confidence || "unrated"} confidence · {field.name || field.id || "unlabelled field"}</span>
                  <button type="button" className="tg-small-action" onClick={() => copyValue(value)}>Copy value</button>
                </div>;
              })}
            </div>
            <div className="tg-actions">
              <a href={task.form_url} target="_blank" rel="noreferrer">Open form</a>
              <button type="button" className="tg-small-action" onClick={() => copyValue(allValues)}>Copy all values</button>
              {task.status === "needs_review" && <button className="tg-small-action" disabled={!!busy} onClick={() => approve(task)}>{busy === task.id ? "Saving…" : "Approve reviewed values"}</button>}
            </div>
          </div>;
        })}
        {!tasks.length && <p className="tg-empty">No form previews yet.</p>}
      </section>
    </main>
  );
}
