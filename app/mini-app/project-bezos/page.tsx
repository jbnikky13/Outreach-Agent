"use client";

import { ensureProjectBezosTelegramSession } from "./telegram-session";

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
  const [candidateForm, setCandidateForm] = useState<CandidateForm>(emptyCandidate);
  const [preferencesForm, setPreferencesForm] = useState<PreferencesForm>(emptyPreferences);
  const [candidateExists, setCandidateExists] = useState(false);
  const [candidateLoadError, setCandidateLoadError] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function load() {
    const response = await fetch("/api/telegram/candidate-profile", {
      credentials: "same-origin",
      cache: "no-store"
    });
    let payload: any = {};
    try { payload = await response.json(); }
    catch { throw new Error("Candidate profile API returned an invalid response."); }
    if (!response.ok) throw new Error(payload.error || "Could not load your Project Bezos profile.");
    setCandidateLoadError("");
    if (payload.candidate) {
      setCandidateExists(true);
      setCandidateForm({
        fullName: payload.candidate.full_name ?? "",
        professionalTitle: payload.candidate.professional_title ?? "",
        email: payload.candidate.email ?? "",
        phone: payload.candidate.phone ?? "",
        location: payload.candidate.location ?? "",
        professionalSummary: payload.candidate.professional_summary ?? "",
        skills: (payload.candidate.skills ?? []).join("\n"),
        workHistory: JSON.stringify(payload.candidate.work_history ?? [], null, 2),
        education: JSON.stringify(payload.candidate.education ?? [], null, 2),
        certifications: (payload.candidate.certifications ?? []).join("\n"),
        portfolioUrl: payload.candidate.portfolio_url ?? "",
        linkedinUrl: payload.candidate.linkedin_url ?? "",
        githubUrl: payload.candidate.github_url ?? "",
        workAuthorization: payload.candidate.work_authorization ?? ""
      });
    }
    if (payload.preferences) {
      const pref = payload.preferences;
      setPreferencesForm({
        targetTitles: (pref.target_titles ?? []).join("\n"),
        industries: (pref.industries ?? []).join("\n"),
        preferredLocations: (pref.preferred_locations ?? []).join("\n"),
        workModes: (pref.work_modes ?? []).join("\n"),
        employmentTypes: (pref.employment_types ?? []).join("\n"),
        salaryMin: pref.salary_min == null ? "" : String(pref.salary_min),
        salaryCurrency: pref.salary_currency ?? "USD",
        remoteOnly: pref.remote_only === true,
        sponsorshipRequired: pref.sponsorship_required === true,
        excludeKeywords: (pref.exclude_keywords ?? []).join("\n"),
        preferredSources: (pref.preferred_sources ?? []).join("\n"),
        notes: pref.notes ?? ""
      });
    }
  }

  useEffect(() => {
    ensureProjectBezosTelegramSession()
      .then(() => load())
      .catch((e) => setError(e instanceof Error ? e.message : "Could not authenticate or load PROJECT BEZOS."));
  }, []);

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


  return (
    <main className="tg-shell">
      <header className="tg-header">
        <div className="tg-brand"><div className="tg-mark">PB</div><div><b>PROJECT BEZOS</b><span>Telegram workspace</span></div></div>
        <div className="tg-actions"><a href="/mini-app/project-bezos/applications">Job applications</a></div>
      </header>
      <section className="tg-welcome"><p className="tg-eyebrow">PROJECT BEZOS</p><h1>Your job search, in one place.</h1><p>Set your candidate profile and preferences, discover relevant vacancies, and review tailored application drafts before anything is submitted.</p></section>
      {(error || notice) && <section className={error ? "tg-message tg-message-error" : "tg-message"} role={error ? "alert" : "status"}>{error || notice}<button onClick={() => { setError(""); setNotice(""); }} aria-label="Dismiss">×</button></section>}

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

    </main>
  );
}
