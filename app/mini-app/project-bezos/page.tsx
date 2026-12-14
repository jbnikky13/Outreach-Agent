"use client";

import { ensureProjectBezosTelegramSession } from "../telegram-session";

import { useEffect, useState, type FormEvent } from "react";

type Profile = {
  id: string; name: string; sender_email: string; postal_address: string | null;
  personnel_name: string | null; inquiry_message: string; address_source: string; is_default: boolean;
};
type Batch = {
  id: string; country_code: string; country_name: string; region: string; city: string | null;
  industry: string; sample_limit: number; status: string;
};
type CandidateForm = {
  fullName: string; professionalTitle: string; email: string; phone: string; location: string;
  professionalSummary: string; skills: string; workHistory: string; education: string;
  certifications: string; portfolioUrl: string; linkedinUrl: string; githubUrl: string; workAuthorization: string;
};
type PreferencesForm = {
  targetTitles: string; industries: string; preferredLocations: string; workModes: string;
  employmentTypes: string; salaryMin: string; salaryCurrency: string; remoteOnly: boolean;
  sponsorshipRequired: boolean; excludeKeywords: string; preferredSources: string; notes: string;
};

const emptyProfile = { name: "", senderEmail: "", postalAddress: "", personnelName: "", inquiryMessage: "", isDefault: false };
const emptyBatch = { countryCode: "US", countryName: "United States", region: "", city: "", industry: "", sampleLimit: 25, campaignId: "" };
const emptyManualCompany = { companyName: "", website: "", industry: "", headquarters: "", description: "" };
const emptyCandidate: CandidateForm = {
  fullName: "", professionalTitle: "", email: "", phone: "", location: "", professionalSummary: "",
  skills: "", workHistory: "[]", education: "[]", certifications: "", portfolioUrl: "",
  linkedinUrl: "", githubUrl: "", workAuthorization: ""
};
const emptyPreferences: PreferencesForm = {
  targetTitles: "", industries: "", preferredLocations: "", workModes: "remote",
  employmentTypes: "full-time", salaryMin: "", salaryCurrency: "USD", remoteOnly: false,
  sponsorshipRequired: false, excludeKeywords: "", preferredSources: "company career pages",
  notes: ""
};
const splitLines = (value: string) => value.split(/[,\n]/).map((item) => item.trim()).filter(Boolean);

export default function ProjectBezosPage() {
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [candidateForm, setCandidateForm] = useState<CandidateForm>(emptyCandidate);
  const [preferencesForm, setPreferencesForm] = useState<PreferencesForm>(emptyPreferences);
  const [candidateExists, setCandidateExists] = useState(false);
  const [candidateLoadError, setCandidateLoadError] = useState("");
  const [profileForm, setProfileForm] = useState(emptyProfile);
  const [editingId, setEditingId] = useState("");
  const [batchForm, setBatchForm] = useState(emptyBatch);
  const [manualCompany, setManualCompany] = useState(emptyManualCompany);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function load() {
    const [p, b, c] = await Promise.all([
      fetch("/api/telegram/contact-profiles", { credentials: "same-origin", cache: "no-store" }),
      fetch("/api/telegram/geo-batches", { credentials: "same-origin", cache: "no-store" }),
      fetch("/api/telegram/candidate-profile", { credentials: "same-origin", cache: "no-store" })
    ]);
    const [pj, bj] = await Promise.all([p.json(), b.json()]);
    if (!p.ok || !b.ok) throw new Error(pj.error || bj.error || "Could not load PROJECT BEZOS.");
    setProfiles(pj.profiles ?? []); setBatches(bj.batches ?? []);
    let cj: any = {};
    try {
      cj = await c.json();
      if (!c.ok) throw new Error(cj.error || "Candidate profile tables are not ready.");
      setCandidateLoadError("");
    } catch (candidateError) {
      setCandidateLoadError(candidateError instanceof Error ? candidateError.message : "Candidate profile is temporarily unavailable.");
    }
    if (c.ok && cj.candidate) {
      setCandidateExists(true);
      setCandidateForm({
        fullName: cj.candidate.full_name ?? "", professionalTitle: cj.candidate.professional_title ?? "",
        email: cj.candidate.email ?? "", phone: cj.candidate.phone ?? "", location: cj.candidate.location ?? "",
        professionalSummary: cj.candidate.professional_summary ?? "", skills: (cj.candidate.skills ?? []).join("\n"),
        workHistory: JSON.stringify(cj.candidate.work_history ?? [], null, 2),
        education: JSON.stringify(cj.candidate.education ?? [], null, 2),
        certifications: (cj.candidate.certifications ?? []).join("\n"),
        portfolioUrl: cj.candidate.portfolio_url ?? "", linkedinUrl: cj.candidate.linkedin_url ?? "",
        githubUrl: cj.candidate.github_url ?? "", workAuthorization: cj.candidate.work_authorization ?? ""
      });
    }
    if (c.ok && cj.preferences) {
      const pref = cj.preferences;
      setPreferencesForm({
        targetTitles: (pref.target_titles ?? []).join("\n"), industries: (pref.industries ?? []).join("\n"),
        preferredLocations: (pref.preferred_locations ?? []).join("\n"), workModes: (pref.work_modes ?? []).join("\n"),
        employmentTypes: (pref.employment_types ?? []).join("\n"), salaryMin: pref.salary_min == null ? "" : String(pref.salary_min),
        salaryCurrency: pref.salary_currency ?? "USD", remoteOnly: pref.remote_only === true,
        sponsorshipRequired: pref.sponsorship_required === true, excludeKeywords: (pref.exclude_keywords ?? []).join("\n"),
        preferredSources: (pref.preferred_sources ?? []).join("\n"), notes: pref.notes ?? ""
      });
    }
  }

  useEffect(() => {\n    ensureProjectBezosTelegramSession()\n      .then(() => load())\n      .catch((e) => setError(e instanceof Error ? e.message : "Could not authenticate or load PROJECT BEZOS."));\n  }, []);

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy("profile"); setError(""); setNotice("");
    try {
      const url = editingId ? "/api/telegram/contact-profiles/" + editingId : "/api/telegram/contact-profiles";
      const response = await fetch(url, {
        method: editingId ? "PATCH" : "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(profileForm)
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Could not save profile.");
      setProfileForm(emptyProfile); setEditingId(""); await load();
      setNotice(editingId ? "Contact profile updated." : "Contact profile saved.");
    } catch (e) { setError(e instanceof Error ? e.message : "Could not save profile."); }
    finally { setBusy(""); }
  }

  function editProfile(profile: Profile) {
    setEditingId(profile.id);
    setProfileForm({
      name: profile.name, senderEmail: profile.sender_email, postalAddress: profile.postal_address ?? "",
      personnelName: profile.personnel_name ?? "", inquiryMessage: profile.inquiry_message, isDefault: profile.is_default
    });
    setError(""); setNotice("Editing " + profile.name);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function deleteProfile(profile: Profile) {
    if (!window.confirm("Delete the contact profile “" + profile.name + "”?")) return;
    setBusy("delete:" + profile.id); setError(""); setNotice("");
    try {
      const response = await fetch("/api/telegram/contact-profiles/" + profile.id, { method: "DELETE", credentials: "same-origin" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Could not delete profile.");
      await load(); setNotice("Contact profile deleted.");
      if (editingId === profile.id) { setEditingId(""); setProfileForm(emptyProfile); }
    } catch (e) { setError(e instanceof Error ? e.message : "Could not delete profile."); }
    finally { setBusy(""); }
  }

  async function saveCandidate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy("candidate"); setError(""); setNotice("");
    try {
      let workHistory: unknown; let education: unknown;
      try { workHistory = JSON.parse(candidateForm.workHistory || "[]"); education = JSON.parse(candidateForm.education || "[]"); }
      catch { throw new Error("Work history and education must be valid JSON arrays."); }
      if (!Array.isArray(workHistory) || !Array.isArray(education)) throw new Error("Work history and education must be JSON arrays.");
      const response = await fetch("/api/telegram/candidate-profile", {
        method: "PUT", credentials: "same-origin", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          candidate: {
            ...candidateForm, skills: splitLines(candidateForm.skills), certifications: splitLines(candidateForm.certifications),
            workHistory, education
          },
          preferences: {
            ...preferencesForm, targetTitles: splitLines(preferencesForm.targetTitles), industries: splitLines(preferencesForm.industries),
            preferredLocations: splitLines(preferencesForm.preferredLocations), workModes: splitLines(preferencesForm.workModes),
            employmentTypes: splitLines(preferencesForm.employmentTypes), excludeKeywords: splitLines(preferencesForm.excludeKeywords),
            preferredSources: splitLines(preferencesForm.preferredSources)
          }
        })
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Could not save candidate information.");
      setCandidateExists(true); setNotice("Candidate profile and job preferences saved. No applications have been submitted.");
    } catch (e) { setError(e instanceof Error ? e.message : "Could not save candidate information."); }
    finally { setBusy(""); }
  }

  async function createBatch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy("batch"); setError(""); setNotice("");
    try {
      const response = await fetch("/api/telegram/geo-batches", {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(batchForm)
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Could not create geographic batch.");
      await load(); setBatchForm({ ...emptyBatch, countryCode: batchForm.countryCode, countryName: batchForm.countryName });
      setNotice("Geographic batch saved. Business discovery has not started.");
    } catch (e) { setError(e instanceof Error ? e.message : "Could not create batch."); }
    finally { setBusy(""); }
  }

  async function addManualCompany(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy("manual-company"); setError(""); setNotice("");
    try {
      const response = await fetch("/api/telegram/companies", {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(manualCompany)
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Could not add this business.");
      setManualCompany(emptyManualCompany);
      setNotice(payload.contactPageFound
        ? "Business saved. A contact page was detected for review; no message was sent."
        : "Business saved. No contact page was detected; you can add or inspect it later.");
    } catch (e) { setError(e instanceof Error ? e.message : "Could not add this business."); }
    finally { setBusy(""); }
  }

  return (
    <main className="tg-shell">
      <header className="tg-header">
        <div className="tg-brand"><div className="tg-mark">PB</div><div><b>PROJECT BEZOS</b><span>Telegram workspace</span></div></div>
        <div className="tg-actions"><a href="/mini-app/project-bezos/applications">Job applications</a><a href="/mini-app/project-bezos/discovery">Business discovery</a></div>
      </header>
      <section className="tg-welcome"><p className="tg-eyebrow">PROJECT BEZOS</p><h1>Business research and job applications.</h1><p>Manage your candidate details, company research and reviewed application workflows in one workspace.</p></section>
      {(error || notice) && <section className={error ? "tg-message tg-message-error" : "tg-message"} role={error ? "alert" : "status"}>{error || notice}<button onClick={() => { setError(""); setNotice(""); }} aria-label="Dismiss">×</button></section>}

      <section className="tg-panel">
        <div className="tg-panel-head"><h2>{editingId ? "Edit contact profile" : "Create contact profile"}</h2></div>
        <p className="tg-note">Enter your contact details manually. A connected Outlook or Gmail mailbox is optional and is not required to create a profile, research businesses, or prepare application materials. The sender email is contact information only; this screen does not access your inbox or send email.</p>
        <form className="tg-form" onSubmit={saveProfile}>
          <label>Profile name<input required maxLength={100} value={profileForm.name} onChange={(e) => setProfileForm({ ...profileForm, name: e.target.value })} placeholder="Business development profile" /></label>
          <label>Sender email<input required type="email" maxLength={320} value={profileForm.senderEmail} onChange={(e) => setProfileForm({ ...profileForm, senderEmail: e.target.value })} placeholder="you@company.com" /></label>
          <label>Physical / postal address<textarea rows={2} maxLength={1000} value={profileForm.postalAddress} onChange={(e) => setProfileForm({ ...profileForm, postalAddress: e.target.value })} placeholder="Street, city, state, postal code, country" /></label>
          <label>Personnel / contact name<input maxLength={160} value={profileForm.personnelName} onChange={(e) => setProfileForm({ ...profileForm, personnelName: e.target.value })} placeholder="Your name or responsible personnel" /></label>
          <label>Inquiry message<textarea rows={4} maxLength={5000} value={profileForm.inquiryMessage} onChange={(e) => setProfileForm({ ...profileForm, inquiryMessage: e.target.value })} placeholder="Your reusable inquiry message" /></label>
          <label className="tg-check"><input type="checkbox" checked={profileForm.isDefault} onChange={(e) => setProfileForm({ ...profileForm, isDefault: e.target.checked })} /> Set as default profile</label>
          <div className="tg-actions"><button className="tg-primary" disabled={!!busy}>{busy === "profile" ? "Saving…" : editingId ? "Update profile" : "Save profile"}</button>{editingId && <button type="button" className="tg-small-action" onClick={() => { setEditingId(""); setProfileForm(emptyProfile); }}>Cancel edit</button>}</div>
        </form>
        <h2 className="tg-subheading">Saved contact profiles</h2>
        {profiles.map((profile) => <div className="tg-list-row" key={profile.id}><div><b>{profile.name} {profile.is_default ? "· Default" : ""}</b><span>{profile.sender_email} · {profile.personnel_name || "No personnel name"} · {profile.postal_address ? "Address saved" : "Address missing"}</span></div><div className="tg-actions"><button className="tg-small-action" onClick={() => editProfile(profile)}>Edit</button><button className="tg-small-action" disabled={!!busy} onClick={() => deleteProfile(profile)}>{busy === "delete:" + profile.id ? "Deleting…" : "Delete"}</button></div></div>)}
        {!profiles.length && <p className="tg-empty">No contact profiles saved yet.</p>}
      </section>

      <section className="tg-panel">
        <h2>{candidateExists ? "Candidate profile & job preferences" : "Create candidate profile & job preferences"}</h2>
        {candidateLoadError && <p className="tg-note" role="status">Candidate profile storage is unavailable: {candidateLoadError} Contact profiles and geographic batches remain available. Retry after the staging database issue is resolved.</p>}
        <p className="tg-note">This is your job-application identity, separate from the reusable business contact profile above. Only enter facts you can verify. These details are used to tailor job matches and draft applications; they do not authorize automatic submission.</p>
        <form className="tg-form" onSubmit={saveCandidate}>
          <h3>Candidate details</h3>
          <label>Full legal / professional name<input maxLength={160} value={candidateForm.fullName} onChange={(e) => setCandidateForm({ ...candidateForm, fullName: e.target.value })} /></label>
          <label>Professional title<input maxLength={200} value={candidateForm.professionalTitle} onChange={(e) => setCandidateForm({ ...candidateForm, professionalTitle: e.target.value })} placeholder="e.g. Licensed Pharmacist · AI / Automation" /></label>
          <label>Application email<input type="email" maxLength={320} value={candidateForm.email} onChange={(e) => setCandidateForm({ ...candidateForm, email: e.target.value })} /></label>
          <label>Phone<input maxLength={80} value={candidateForm.phone} onChange={(e) => setCandidateForm({ ...candidateForm, phone: e.target.value })} /></label>
          <label>Current location<input maxLength={200} value={candidateForm.location} onChange={(e) => setCandidateForm({ ...candidateForm, location: e.target.value })} placeholder="City, country" /></label>
          <label>Professional summary<textarea rows={4} maxLength={5000} value={candidateForm.professionalSummary} onChange={(e) => setCandidateForm({ ...candidateForm, professionalSummary: e.target.value })} /></label>
          <label>Skills (one per line)<textarea rows={3} value={candidateForm.skills} onChange={(e) => setCandidateForm({ ...candidateForm, skills: e.target.value })} /></label>
          <label>Work history (JSON array)<textarea rows={5} value={candidateForm.workHistory} onChange={(e) => setCandidateForm({ ...candidateForm, workHistory: e.target.value })} placeholder={'[{"role":"Role","employer":"Employer","startDate":"YYYY-MM","endDate":"YYYY-MM or Present","achievements":["Verified achievement"]}]'} /></label>
          <label>Education (JSON array)<textarea rows={4} value={candidateForm.education} onChange={(e) => setCandidateForm({ ...candidateForm, education: e.target.value })} placeholder={'[{"qualification":"Degree","institution":"Institution","year":"YYYY"}]'} /></label>
          <label>Licences / certifications (one per line)<textarea rows={3} value={candidateForm.certifications} onChange={(e) => setCandidateForm({ ...candidateForm, certifications: e.target.value })} /></label>
          <label>Work authorization / visa status (optional)<input maxLength={500} value={candidateForm.workAuthorization} onChange={(e) => setCandidateForm({ ...candidateForm, workAuthorization: e.target.value })} /></label>
          <label>Portfolio URL<input type="url" maxLength={500} value={candidateForm.portfolioUrl} onChange={(e) => setCandidateForm({ ...candidateForm, portfolioUrl: e.target.value })} placeholder="https://" /></label>
          <label>LinkedIn URL<input type="url" maxLength={500} value={candidateForm.linkedinUrl} onChange={(e) => setCandidateForm({ ...candidateForm, linkedinUrl: e.target.value })} placeholder="https://" /></label>
          <label>GitHub URL<input type="url" maxLength={500} value={candidateForm.githubUrl} onChange={(e) => setCandidateForm({ ...candidateForm, githubUrl: e.target.value })} placeholder="https://" /></label>
          <h3>Job search preferences</h3>
          <label>Target job titles (one per line)<textarea rows={3} value={preferencesForm.targetTitles} onChange={(e) => setPreferencesForm({ ...preferencesForm, targetTitles: e.target.value })} /></label>
          <label>Industries (one per line)<textarea rows={3} value={preferencesForm.industries} onChange={(e) => setPreferencesForm({ ...preferencesForm, industries: e.target.value })} /></label>
          <label>Preferred locations (one per line)<textarea rows={3} value={preferencesForm.preferredLocations} onChange={(e) => setPreferencesForm({ ...preferencesForm, preferredLocations: e.target.value })} /></label>
          <label>Work modes (e.g. remote, hybrid, onsite)<input value={preferencesForm.workModes} onChange={(e) => setPreferencesForm({ ...preferencesForm, workModes: e.target.value })} /></label>
          <label>Employment types (e.g. full-time, contract, part-time)<input value={preferencesForm.employmentTypes} onChange={(e) => setPreferencesForm({ ...preferencesForm, employmentTypes: e.target.value })} /></label>
          <label>Minimum salary / compensation<input type="number" min="0" step="0.01" value={preferencesForm.salaryMin} onChange={(e) => setPreferencesForm({ ...preferencesForm, salaryMin: e.target.value })} /></label>
          <label>Salary currency (3-letter code)<input maxLength={3} value={preferencesForm.salaryCurrency} onChange={(e) => setPreferencesForm({ ...preferencesForm, salaryCurrency: e.target.value.toUpperCase() })} /></label>
          <label className="tg-check"><input type="checkbox" checked={preferencesForm.remoteOnly} onChange={(e) => setPreferencesForm({ ...preferencesForm, remoteOnly: e.target.checked })} /> Remote roles only</label>
          <label className="tg-check"><input type="checkbox" checked={preferencesForm.sponsorshipRequired} onChange={(e) => setPreferencesForm({ ...preferencesForm, sponsorshipRequired: e.target.checked })} /> Visa sponsorship required</label>
          <label>Exclude keywords (one per line)<textarea rows={2} value={preferencesForm.excludeKeywords} onChange={(e) => setPreferencesForm({ ...preferencesForm, excludeKeywords: e.target.value })} /></label>
          <label>Preferred job sources (one per line)<textarea rows={2} value={preferencesForm.preferredSources} onChange={(e) => setPreferencesForm({ ...preferencesForm, preferredSources: e.target.value })} /></label>
          <label>Additional preferences / constraints<textarea rows={3} maxLength={3000} value={preferencesForm.notes} onChange={(e) => setPreferencesForm({ ...preferencesForm, notes: e.target.value })} /></label>
          <button className="tg-primary" disabled={!!busy || !!candidateLoadError}>{busy === "candidate" ? "Saving…" : "Save candidate profile & preferences"}</button>
        </form>
      </section>

      <section className="tg-panel">
        <h2>Create a geographic batch</h2>
        <p className="tg-note">Work through one state or region at a time. The batch limit is capped at 50. Saving a batch does not start discovery yet.</p>
        <form className="tg-form" onSubmit={createBatch}>
          <label>Country name<input required maxLength={100} value={batchForm.countryName} onChange={(e) => setBatchForm({ ...batchForm, countryName: e.target.value })} /></label>
          <label>Country code<input required minLength={2} maxLength={2} value={batchForm.countryCode} onChange={(e) => setBatchForm({ ...batchForm, countryCode: e.target.value.toUpperCase() })} placeholder="US" /></label>
          <label>State / region<input required maxLength={120} value={batchForm.region} onChange={(e) => setBatchForm({ ...batchForm, region: e.target.value })} placeholder="Alabama" /></label>
          <label>City (optional)<input maxLength={120} value={batchForm.city} onChange={(e) => setBatchForm({ ...batchForm, city: e.target.value })} placeholder="Mobile" /></label>
          <label>Industry / business type<input required maxLength={160} value={batchForm.industry} onChange={(e) => setBatchForm({ ...batchForm, industry: e.target.value })} placeholder="Marine companies" /></label>
          <label>Maximum sample size<input required type="number" min={1} max={50} value={batchForm.sampleLimit} onChange={(e) => setBatchForm({ ...batchForm, sampleLimit: Number(e.target.value) })} /></label>
          <button className="tg-primary" disabled={!!busy}>{busy === "batch" ? "Saving…" : "Save geographic batch"}</button>
        </form>
        <h2 className="tg-subheading">Your geographic batches</h2>
        {batches.map((batch) => <div className="tg-list-row" key={batch.id}><div><b>{batch.industry} · {batch.region}, {batch.country_name}</b><span>{batch.city ? batch.city + " · " : ""}Maximum {batch.sample_limit} businesses · {batch.status}</span></div><small>Not started</small></div>)}
        {!batches.length && <p className="tg-empty">No geographic batches yet.</p>}
      </section>

      <section className="tg-panel">
        <h2>Add a business manually</h2>
        <p className="tg-note">Use this when free search is unavailable or returns incomplete results. Enter a business you have identified; the app checks its public website for a contact page. This does not contact the business or submit a form.</p>
        <form className="tg-form" onSubmit={addManualCompany}>
          <label>Business name<input required minLength={2} maxLength={200} value={manualCompany.companyName} onChange={(e) => setManualCompany({ ...manualCompany, companyName: e.target.value })} placeholder="Company name" /></label>
          <label>Official website (HTTPS)<input required type="url" maxLength={500} value={manualCompany.website} onChange={(e) => setManualCompany({ ...manualCompany, website: e.target.value })} placeholder="https://example.com" /></label>
          <label>Industry (optional)<input maxLength={160} value={manualCompany.industry} onChange={(e) => setManualCompany({ ...manualCompany, industry: e.target.value })} placeholder="Industry or business type" /></label>
          <label>Location / headquarters (optional)<input maxLength={240} value={manualCompany.headquarters} onChange={(e) => setManualCompany({ ...manualCompany, headquarters: e.target.value })} placeholder="City, state, country" /></label>
          <label>Notes (optional)<textarea rows={2} maxLength={1000} value={manualCompany.description} onChange={(e) => setManualCompany({ ...manualCompany, description: e.target.value })} placeholder="Why this business is relevant" /></label>
          <button className="tg-primary" disabled={!!busy}>{busy === "manual-company" ? "Saving and checking website…" : "Add business for review"}</button>
        </form>
      </section>
    </main>
  );
}
