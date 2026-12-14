"use client";

import { ensureProjectBezosTelegramSession } from "../telegram-session";

import { useEffect, useMemo, useState } from "react";

type Opportunity = {
  id: string; source_name: string; title: string; company_name: string; location: string;
  remote: boolean; employment_type: string | null; salary_text: string | null;
  source_url: string; application_url: string | null; published_at: string | null;
  verification_status: string; match_score: number; match_reasons: string[]; match_status: string;
  description: string;
};
type Version = {
  id: string; version_no: number; content: any; content_hash: string; status: string; created_at: string;
};
type Application = {
  id: string; status: string; current_version: number; approved_version_id: string | null;
  job_opportunities: Opportunity | Opportunity[]; application_versions: Version[];
};

export default function ProjectBezosApplicationsPage() {
  const [opportunities, setOpportunities] = useState<Opportunity[]>([]);
  const [applications, setApplications] = useState<Application[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [coverLetter, setCoverLetter] = useState("");
  const [emailSubject, setEmailSubject] = useState("");
  const [emailBody, setEmailBody] = useState("");
  const [formAnswers, setFormAnswers] = useState<any[]>([]);
  const [missingInfo, setMissingInfo] = useState("");
  const [formUrl, setFormUrl] = useState("");
  const [formToken, setFormToken] = useState("");
  const [formExpires, setFormExpires] = useState("");
  const [officialUrls, setOfficialUrls] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const selected = applications.find(item => item.id === selectedId) ?? null;
  const opportunityFor = (app: Application) => Array.isArray(app.job_opportunities) ? app.job_opportunities[0] : app.job_opportunities;
  const currentVersion = useMemo(() => {
    if (!selected) return null;
    return [...(selected.application_versions ?? [])].sort((a, b) => b.version_no - a.version_no)[0] ?? null;
  }, [selected]);

  async function load() {
    const [opResponse, appResponse] = await Promise.all([
      fetch("/api/telegram/job-opportunities", { cache: "no-store" }),
      fetch("/api/telegram/job-applications", { cache: "no-store" })
    ]);
    const [opData, appData] = await Promise.all([opResponse.json(), appResponse.json()]);
    if (!opResponse.ok || !appResponse.ok) throw new Error(opData.error || appData.error || "Could not load job applications.");
    setOpportunities(opData.opportunities ?? []);
    setApplications(appData.applications ?? []);
    const params = new URLSearchParams(window.location.search);
    const requested = params.get("id");
    if (requested && appData.applications?.some((item: Application) => item.id === requested)) setSelectedId(requested);
  }

  useEffect(() => {
    ensureProjectBezosTelegramSession()
      .then(() => load())
      .catch(cause => setError(cause instanceof Error ? cause.message : "Could not authenticate or load applications."));
  }, []);

  useEffect(() => {
    if (!selected || !currentVersion) return;
    const content = currentVersion.content ?? {};
    setCoverLetter(content.coverLetter ?? "");
    setEmailSubject(content.emailSubject ?? "");
    setEmailBody(content.emailBody ?? "");
    setFormAnswers(Array.isArray(content.formAnswers) ? content.formAnswers : []);
    setMissingInfo((content.missingInformation ?? []).join("\n"));
    const job = opportunityFor(selected);
    setFormUrl(job?.application_url || job?.source_url || "");
    setFormToken(""); setFormExpires("");
  }, [selectedId, currentVersion?.id]);

  async function runDiscovery() {
    setBusy("discover"); setError(""); setNotice("");
    try {
      const response = await fetch("/api/telegram/job-opportunities", { method: "POST" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Job discovery failed.");
      await load();
      setNotice("Fetched " + data.count + " listings · " + data.matched + " strong matches · " + data.review + " for manual review." + (data.sourceErrors?.length ? " Some sources were unavailable: " + data.sourceErrors.join("; ") : ""));
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Job discovery failed."); }
    finally { setBusy(""); }
  }

  async function confirmEmployer(job: Opportunity) {
    const officialUrl = officialUrls[job.id]?.trim();
    if (!officialUrl) { setError("Paste the employer's official vacancy or application URL after checking it."); return; }
    if (!window.confirm("Have you opened and confirmed this exact vacancy on the employer's official website?")) return;
    setBusy("verify:" + job.id); setError(""); setNotice("");
    try {
      const response = await fetch("/api/telegram/job-opportunities/" + job.id, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "confirm_employer", officialUrl })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not record employer verification.");
      await load(); setNotice("Employer vacancy verification recorded against the URL you supplied.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Verification failed."); }
    finally { setBusy(""); }
  }

  async function generateDraft(job: Opportunity) {
    setBusy(job.id); setError(""); setNotice("");
    try {
      const response = await fetch("/api/telegram/job-applications", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ opportunityId: job.id })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Draft generation failed.");
      await load(); setSelectedId(data.application.id);
      setNotice(data.telegramNotified ? "Draft created and Telegram review notification sent." : "Draft created. Telegram notification was not delivered; review it here.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Draft generation failed."); }
    finally { setBusy(""); }
  }

  async function saveEdit() {
    if (!selected || !currentVersion) return;
    setBusy("save"); setError(""); setNotice("");
    try {
      const response = await fetch("/api/telegram/job-applications/" + selected.id, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "edit", expectedVersion: selected.current_version,
          content: {
            ...currentVersion.content, coverLetter, emailSubject, emailBody, formAnswers,
            missingInformation: missingInfo.split("\n").map(value => value.trim()).filter(Boolean)
          }
        })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not save edits.");
      await load(); setNotice("Saved as a new draft version. Any previous approval has been invalidated.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not save edits."); }
    finally { setBusy(""); }
  }

  async function regenerateSection(target: "coverLetter" | "answer", index?: number) {
    if (!selected) return;
    setBusy(target === "coverLetter" ? "regen-cover" : "regen-answer:" + index);
    setError(""); setNotice("");
    try {
      const response = await fetch("/api/telegram/job-applications/" + selected.id + "/regenerate", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target, index })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not regenerate this section.");
      if (target === "coverLetter") setCoverLetter(data.text);
      else setFormAnswers(previous => previous.map((item, i) => i === index ? { ...item, answer: data.text, confidence: "medium" } : item));
      setNotice("Only this section was regenerated. Review it and save edits to create a new version.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Regeneration failed."); }
    finally { setBusy(""); }
  }

  async function approve() {
    if (!selected || !currentVersion) return;
    if (!window.confirm("Approve version " + currentVersion.version_no + " exactly as shown? This authorizes preparation of a form-fill handoff, but will not submit the application.")) return;
    setBusy("approve"); setError(""); setNotice("");
    try {
      const response = await fetch("/api/telegram/job-applications/" + selected.id, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "approve", versionId: currentVersion.id, contentHash: currentVersion.content_hash })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Approval failed.");
      await load(); setNotice("Exact version approved. No application has been submitted.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Approval failed."); }
    finally { setBusy(""); }
  }

  async function reject() {
    if (!selected) return;
    if (!window.confirm("Reject this application draft?")) return;
    setBusy("reject"); setError(""); setNotice("");
    try {
      const response = await fetch("/api/telegram/job-applications/" + selected.id, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reject", expectedVersion: selected.current_version })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Rejection failed.");
      await load(); setNotice("Draft rejected. No application was submitted.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Rejection failed."); }
    finally { setBusy(""); }
  }

  async function prepareFormFill() {
    if (!selected) return;
    setBusy("form"); setError(""); setNotice(""); setFormToken("");
    try {
      const response = await fetch("/api/telegram/job-applications/" + selected.id + "/form-assist", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "prepare", targetUrl: formUrl })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not prepare browser form filling.");
      setFormToken(data.applicationId + "." + data.token); setFormExpires(data.expiresAt);
      setNotice("One-time form-fill token created. It can be redeemed once within 15 minutes and cannot submit the form.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not prepare form filling."); }
    finally { setBusy(""); }
  }

  async function copyToken() {
    try { await navigator.clipboard.writeText(formToken); setNotice("One-time token copied."); }
    catch { setError("Clipboard access is unavailable. Select and copy the token manually."); }
  }

  return (
    <main className="tg-shell">
      <header className="tg-header">
        <div className="tg-brand"><div className="tg-mark">PB</div><div><b>PROJECT BEZOS</b><span>Job applications</span></div></div>
        <a href="/mini-app/project-bezos">Candidate profile & preferences</a>
      </header>
      <section className="tg-welcome">
        <p className="tg-eyebrow">JOB SEARCH WORKFLOW</p>
        <h1>Discover. Match. Apply with control.</h1>
        <p>Public job feeds are refreshed at most once every six hours. A source listing is not treated as employer-verified until you check the employer's official vacancy page.</p>
      </section>
      {(error || notice) && <section className={error ? "tg-message tg-message-error" : "tg-message"} role={error ? "alert" : "status"}>{error || notice}</section>}
      <section className="tg-panel">
        <div className="tg-panel-head"><h2>Vacancy discovery</h2><button className="tg-primary" disabled={!!busy} onClick={runDiscovery}>{busy === "discover" ? "Searching…" : "Discover and match vacancies"}</button></div>
        <p className="tg-note">Sources: Remotive (remote listings; attribution and source links retained) and Arbeitnow. Matching is a transparent keyword score, not a hiring prediction. Listings remain provider-active until checked against the employer's official page.</p>
        {opportunities.map(job => <div className="tg-list-row" key={job.id}>
          <div className="tg-review-task">
            <b>{job.title} — {job.company_name}</b>
            <span>{job.location || "Location not supplied"} · {job.remote ? "Remote" : "Not marked remote"} · {job.employment_type || "Type not supplied"}</span>
            <span>Match {job.match_score}/100 · {job.match_status} · {job.verification_status} · {job.source_name}</span>
            <span>{(job.match_reasons || []).join(" · ")}</span>
            <a href={job.source_url} target="_blank" rel="noreferrer">Open original listing / verify vacancy</a>
            {job.verification_status === "employer_verified" ? <span>Employer page checked and confirmed</span> : <>
              <label>Employer's official vacancy / application URL<input type="url" value={officialUrls[job.id] ?? ""} onChange={event => setOfficialUrls(previous => ({ ...previous, [job.id]: event.target.value }))} placeholder="Paste official company careers URL after checking it" /></label>
              <button type="button" className="tg-small-action" disabled={!!busy} onClick={() => confirmEmployer(job)}>{busy === "verify:" + job.id ? "Saving…" : "I verified this on employer site"}</button>
            </>}
          </div>
          <div className="tg-actions">
            <button className="tg-small-action" disabled={!!busy || job.match_status === "excluded"} onClick={() => generateDraft(job)}>{busy === job.id ? "Drafting…" : "Prepare application draft"}</button>
          </div>
        </div>)}
        {!opportunities.length && <p className="tg-empty">No vacancies yet. Complete your candidate profile and add target job titles first.</p>}
      </section>
      <section className="tg-panel">
        <h2>Application review queue</h2>
        {applications.map(app => {
          const job = opportunityFor(app);
          const latest = [...(app.application_versions || [])].sort((a, b) => b.version_no - a.version_no)[0];
          return <button type="button" className="tg-list-row" key={app.id} onClick={() => setSelectedId(app.id)} style={{ width: "100%", textAlign: "left" }}>
            <span><b>{job?.title || "Application"} — {job?.company_name || "Employer"}</b><span>Status: {app.status} · Version {app.current_version}</span></span>
            <span>{latest?.status || "No draft"}</span>
          </button>;
        })}
        {!applications.length && <p className="tg-empty">No application drafts yet.</p>}
      </section>
      {selected && currentVersion && <section className="tg-panel">
        <h2>Review application · version {currentVersion.version_no}</h2>
        <p className="tg-note">Every edit creates a new immutable version and invalidates any previous approval. Review all facts, attachments and answers before approving.</p>
        <label>Cover letter<textarea rows={12} value={coverLetter} onChange={event => setCoverLetter(event.target.value)} disabled={selected.status === "submitted"} /></label>
        <button type="button" className="tg-small-action" disabled={!!busy} onClick={() => regenerateSection("coverLetter")}>{busy === "regen-cover" ? "Regenerating…" : "Regenerate cover letter only"}</button>
        <label>Email subject<input value={emailSubject} onChange={event => setEmailSubject(event.target.value)} /></label>
        <label>Email body<textarea rows={8} value={emailBody} onChange={event => setEmailBody(event.target.value)} /></label>
        <section className="tg-review-task">
          <h3>Application questions and answers</h3>
          <p className="tg-note">Edit each answer separately. Factual basis and confidence are retained for review.</p>
          {formAnswers.map((item, index) => <div className="tg-panel" key={index}>
            <label>Question {index + 1}<textarea rows={2} value={item.question ?? ""} onChange={event => setFormAnswers(previous => previous.map((answer, i) => i === index ? { ...answer, question: event.target.value } : answer))} /></label>
            <label>Answer<textarea rows={4} value={item.answer ?? ""} onChange={event => setFormAnswers(previous => previous.map((answer, i) => i === index ? { ...answer, answer: event.target.value, confidence: "medium" } : answer))} /></label>
            <label>Factual basis<textarea rows={2} value={item.basis ?? ""} onChange={event => setFormAnswers(previous => previous.map((answer, i) => i === index ? { ...answer, basis: event.target.value } : answer))} /></label>
            <span className="tg-note">Confidence: {item.confidence || "not specified"}</span>
            <button type="button" className="tg-small-action" disabled={!!busy || !item.question?.trim()} onClick={() => regenerateSection("answer", index)}>{busy === "regen-answer:" + index ? "Regenerating…" : "Regenerate this answer only"}</button>
          </div>)}
          <button type="button" className="tg-small-action" onClick={() => setFormAnswers(previous => [...previous, { question: "", answer: "", basis: "", confidence: "missing" }])}>Add application question</button>
        </section>
        <label>Missing information / questions (one per line)<textarea rows={4} value={missingInfo} onChange={event => setMissingInfo(event.target.value)} /></label>
        <div className="tg-actions">
          <button className="tg-small-action" disabled={!!busy || ["submitted","submission_failed"].includes(selected.status)} onClick={saveEdit}>{busy === "save" ? "Saving…" : "Save edits as new version"}</button>
          {["needs_review","changes_requested"].includes(selected.status) && <button className="tg-small-action" disabled={!!busy} onClick={approve}>{busy === "approve" ? "Approving…" : "Approve exact version"}</button>}
          {["needs_review","changes_requested"].includes(selected.status) && <button className="tg-small-action" disabled={!!busy} onClick={reject}>Reject draft</button>}
        </div>
        <p className="tg-note">Version hash: {currentVersion.content_hash}</p>
        {selected.status === "approved" && <div className="tg-review-task">
          <h3>Browser-assisted form filling</h3>
          <p className="tg-note">This handoff requires the exact approved version. It fills supported visible text, email, phone, URL, textarea and select fields in a compatible desktop browser extension. It never uploads files, accepts legal declarations, solves challenges, or submits the form.</p>
          <label>Public application form URL<input type="url" value={formUrl} onChange={event => setFormUrl(event.target.value)} placeholder="https://employer.example/careers/apply" /></label>
          <button className="tg-small-action" disabled={!!busy || !formUrl} onClick={prepareFormFill}>{busy === "form" ? "Preparing…" : "Create one-time form-fill token"}</button>
          {formToken && <>
            <label>One-time token · expires {formExpires}<textarea rows={3} readOnly value={formToken} /></label>
            <button className="tg-small-action" onClick={copyToken}>Copy one-time token</button>
            <p className="tg-note">Use the browser extension on the same website within 15 minutes. The token is single-use. You must inspect every filled field and press the website's own Submit button yourself.</p>
          </>}
        </div>}
      </section>}
      <section className="tg-panel">
        <h2>Browser helper installation</h2>
        <p className="tg-note">The extension source is in <code>browser-extension/project-bezos-fill</code>. Install it as an unpacked extension in Chrome or Edge on desktop (or a compatible Android browser). iPhone Safari does not support this Chrome extension; use the editable form answers for manual copy/paste there.</p>
        <a href="https://github.com/jbnikky13/Outreach-Agent/tree/feat/project-bezos-job-application-assistant/browser-extension/project-bezos-fill" target="_blank" rel="noreferrer">View browser helper source</a>
      </section>
    </main>
  );
}
