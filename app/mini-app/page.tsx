"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { getSupabaseBrowserClient } from "../../lib/supabase";

type Campaign = { id: string; name: string; topic: string | null; goal: string | null; status: string };
type Prospect = { id: string; name: string; company: string | null; email: string; status: string; campaign_id: string | null };
type Draft = { id: string; prospect_id: string; subject: string; body: string; status: "pending" | "approved"; created_at: string };
type Research = { id: string; company_name: string; website: string | null; industry: string | null; research_status: string };
type Activity = { id: string; type: string; detail: string | null; created_at: string; prospect_id: string | null; campaign_id: string | null };
type Mailbox = { id: string; provider: "gmail" | "outlook"; email: string; displayName: string | null; active: boolean; selected: boolean; lastVerifiedAt: string | null };
type Dashboard = {
  workspace: { id: string; role: string };
  summary: { campaigns: number; prospects: number; awaitingApproval: number; approvedUnsent: number; researchedCompanies: number };
  campaigns: Campaign[];
  prospects: Prospect[];
  drafts: Draft[];
  research: Research[];
  activities: Activity[];
};

declare global {
  interface Window {
    Telegram?: {
      WebApp?: {
        initData: string;
        ready: () => void;
        expand: () => void;
        close: () => void;
        colorScheme?: "light" | "dark";
      };
    };
  }
}

type View = "Overview" | "Campaigns" | "Prospects" | "Approvals" | "Research" | "Mailboxes";

export default function TelegramMiniApp() {
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [mailboxes, setMailboxes] = useState<Mailbox[]>([]);
  const [view, setView] = useState<View>("Overview");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loggingOut, setLoggingOut] = useState(false);
  const [busy, setBusy] = useState("");
  const [selectedCampaign, setSelectedCampaign] = useState("");
  const [campaignForm, setCampaignForm] = useState({ name: "", topic: "", goal: "", audience: "" });
  const [prospectForm, setProspectForm] = useState({ name: "", company: "", email: "", reason: "" });
  const [needsLink, setNeedsLink] = useState(false);
  const [linkEmail, setLinkEmail] = useState("");
  const [linkPassword, setLinkPassword] = useState("");
  const [linkBusy, setLinkBusy] = useState(false);
  const [registerBusy, setRegisterBusy] = useState(false);
  const [registerMode, setRegisterMode] = useState(false);
  const [linkMessage, setLinkMessage] = useState("");
  const [workspaceOptions, setWorkspaceOptions] = useState<Array<{ id: string; name: string; role: string }>>([]);
  const [selectedWorkspace, setSelectedWorkspace] = useState("");

  async function loadDashboard() {
    const response = await fetch("/api/telegram/dashboard", { method: "GET", credentials: "same-origin", cache: "no-store" });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "Could not load your workspace.");
    setDashboard(payload as Dashboard);
    setSelectedCampaign((current) => current || payload.campaigns?.[0]?.id || "");
  }

  async function loadMailboxes() {
    const response = await fetch("/api/mailboxes", { credentials: "same-origin", cache: "no-store" });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "Could not load your mailboxes.");
    setMailboxes(payload.mailboxes ?? []);
  }

  async function refresh() {
    await Promise.all([loadDashboard(), loadMailboxes()]);
  }

  useEffect(() => {
    let active = true;
    async function boot() {
      try {
        const telegram = window.Telegram?.WebApp;
        telegram?.ready();
        telegram?.expand();
        const existing = await fetch("/api/telegram/session", { method: "GET", credentials: "same-origin", cache: "no-store" });
        if (!existing.ok) {
          if (!telegram?.initData) throw new Error("Open Outreach Agent from its Telegram bot to sign in. Website login is not used inside the Mini App.");
          const exchange = await fetch("/api/telegram/session", {
            method: "POST", credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ initData: telegram.initData })
          });
          const result = await exchange.json();
          if (!exchange.ok) {
            if (exchange.status === 403 && String(result.error || "").toLowerCase().includes("not linked")) {
              setNeedsLink(true);
              return;
            }
            throw new Error(result.error || "Telegram sign-in failed.");
          }
        }
        await refresh();
        const query = new URLSearchParams(window.location.search);
        if (query.get("connected") === "1") setNotice("Mailbox connected and selected. Email sending remains disabled.");
        const callbackError = query.get("error");
        if (callbackError) setError(callbackError);
        if (query.has("connected") || callbackError) window.history.replaceState({}, "", window.location.pathname);
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : "Something went wrong.");
      } finally {
        if (active) setLoading(false);
      }
    }
    boot();
    return () => { active = false; };
  }, []);

  const drafts = useMemo(() => dashboard?.drafts ?? [], [dashboard]);
  const campaigns = dashboard?.campaigns ?? [];
  const prospects = dashboard?.prospects ?? [];
  const visibleProspects = prospects.filter((prospect) => prospect.campaign_id === selectedCampaign);
  const research = dashboard?.research ?? [];
  const selectedMailbox = mailboxes.find((mailbox) => mailbox.selected && mailbox.active);

  async function signInWithProvider(provider: "azure" | "google") {
    setRegisterBusy(true); setError(""); setLinkMessage("");
    try {
      const supabase = getSupabaseBrowserClient();
      const { error: oauthError } = await supabase.auth.signInWithOAuth({
        provider,
        options: {
          redirectTo: new URL("/mini-app", window.location.origin).toString(),
          ...(provider === "azure" ? { scopes: "email" } : {})
        }
      });
      if (oauthError) throw new Error(oauthError.message);
    } catch (cause) {
      setLinkMessage(cause instanceof Error ? cause.message : "Social sign-in could not be started.");
      setRegisterBusy(false);
    }
  }

  async function registerAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setRegisterBusy(true); setError(""); setLinkMessage("");
    try {
      const telegram = window.Telegram?.WebApp;
      if (!telegram?.initData) throw new Error("Open this screen from the Outreach Agent bot in Telegram.");

      const supabase = getSupabaseBrowserClient();
      const { data, error: signUpError } = await supabase.auth.signUp({
        email: linkEmail.trim(),
        password: linkPassword,
        options: {
          emailRedirectTo: new URL("/mini-app", window.location.origin).toString()
        }
      });
      if (signUpError) throw new Error(signUpError.message);

      setRegisterMode(false);
      if (data.session?.access_token) {
        // With Supabase Confirm Email disabled on staging, signUp returns a
        // session immediately. Reuse that authenticated session to link the
        // signed Telegram identity and create the user's private workspace.
        await linkTelegramAccount();
      } else {
        setLinkMessage("Your account was created, but this environment still requires email confirmation. Check your inbox, verify the address, then reopen this Mini App and sign in to connect Telegram.");
      }
    } catch (cause) {
      setLinkMessage(cause instanceof Error ? cause.message : "Registration could not be completed.");
    } finally {
      setRegisterBusy(false);
    }
  }

  async function linkTelegramAccount(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    setLinkBusy(true); setError(""); setLinkMessage("");
    try {
      const telegram = window.Telegram?.WebApp;
      if (!telegram?.initData) throw new Error("Open this screen from the Outreach Agent bot in Telegram.");

      const supabase = getSupabaseBrowserClient();
      let accessToken = (await supabase.auth.getSession()).data.session?.access_token;
      if (!accessToken) {
        const { data, error: signInError } = await supabase.auth.signInWithPassword({
          email: linkEmail.trim(),
          password: linkPassword
        });
        if (signInError || !data.session?.access_token) {
          throw new Error(signInError?.message || "Email or password could not be verified.");
        }
        accessToken = data.session.access_token;
      }

      const response = await fetch("/api/telegram/link-account", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "Authorization": "Bearer " + accessToken
        },
        body: JSON.stringify({
          initData: telegram.initData,
          ...(selectedWorkspace ? { workspaceId: selectedWorkspace } : {})
        })
      });
      const payload = await response.json();
      if (response.status === 409 && payload.needsWorkspaceSelection && Array.isArray(payload.workspaces)) {
        setWorkspaceOptions(payload.workspaces);
        setSelectedWorkspace(payload.workspaces[0]?.id || "");
        setLinkMessage("This account belongs to more than one workspace. Choose the workspace to connect to Telegram.");
        return;
      }
      if (!response.ok) throw new Error(payload.error || "Could not link your Telegram account.");

      const exchange = await fetch("/api/telegram/session", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ initData: telegram.initData })
      });
      const sessionResult = await exchange.json();
      if (!exchange.ok) {
        throw new Error(sessionResult.error || "Your account is linked, but the Mini App session could not be started. Close and reopen the Mini App.");
      }

      await supabase.auth.signOut();
      setNeedsLink(false);
      setLinkPassword("");
      await refresh();
      setNotice("Your Outreach Agent account is securely linked to Telegram.");
    } catch (cause) {
      setLinkMessage(cause instanceof Error ? cause.message : "Account linking failed.");
    } finally {
      setLinkBusy(false);
    }
  }

  async function logout() {
    setLoggingOut(true);
    await fetch("/api/telegram/session", { method: "DELETE", credentials: "same-origin" });
    setDashboard(null);
    setMailboxes([]);
    setError("You have signed out. Reopen Outreach Agent from the Telegram bot to sign in again.");
    setLoggingOut(false);
  }

  async function connectMailbox(provider: "gmail" | "outlook") {
    setBusy(provider); setError(""); setNotice("");
    try {
      const response = await fetch("/api/mailboxes/oauth/start", {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider })
      });
      const payload = await response.json();
      if (!response.ok || typeof payload.authorizationUrl !== "string") throw new Error(payload.error || "Could not start mailbox connection.");
      window.location.assign(payload.authorizationUrl);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Mailbox connection failed.");
      setBusy("");
    }
  }

  async function mailboxAction(mailbox: Mailbox, action: "select" | "disconnect") {
    setBusy(mailbox.id + action); setError(""); setNotice("");
    try {
      const response = await fetch("/api/mailboxes", {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, mailboxId: mailbox.id })
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Mailbox update failed.");
      await loadMailboxes();
      setNotice(action === "select" ? mailbox.email + " is now your selected sender." : mailbox.email + " has been disconnected.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Mailbox update failed.");
    } finally { setBusy(""); }
  }

  async function generateDraft(prospect: Prospect) {
    if (!selectedCampaign) { setError("Create a campaign before generating a draft."); return; }
    if (!selectedMailbox) { setView("Mailboxes"); setError("Connect and select your own mailbox before generating drafts."); return; }
    setBusy("generate:" + prospect.id); setError(""); setNotice("");
    try {
      const response = await fetch("/api/drafts/generate", {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ campaignId: selectedCampaign, prospectId: prospect.id })
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Could not generate a draft.");
      await loadDashboard();
      setView("Approvals");
      setNotice("Draft created for " + prospect.name + ". Review it before approving.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Draft generation failed.");
    } finally { setBusy(""); }
  }

  async function createCampaign(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy("campaign-create"); setError(""); setNotice("");
    try {
      const response = await fetch("/api/telegram/campaigns", {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(campaignForm)
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Could not create campaign.");
      setCampaignForm({ name: "", topic: "", goal: "", audience: "" });
      await loadDashboard();
      setSelectedCampaign(payload.campaign.id);
      setNotice("Campaign created.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Campaign creation failed.");
    } finally { setBusy(""); }
  }

  async function createProspect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedCampaign) { setError("Select a campaign first."); return; }
    setBusy("prospect-create"); setError(""); setNotice("");
    try {
      const response = await fetch("/api/telegram/prospects", {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...prospectForm, campaignId: selectedCampaign })
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Could not add prospect.");
      setProspectForm({ name: "", company: "", email: "", reason: "" });
      await loadDashboard();
      setNotice("Prospect added to the selected campaign.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Prospect creation failed.");
    } finally { setBusy(""); }
  }

  async function approveDraft(draft: Draft) {
    const prospect = prospects.find((item) => item.id === draft.prospect_id);
    if (!prospect) { setError("The prospect linked to this draft is unavailable."); return; }
    if (!window.confirm("Approve this exact email draft to " + prospect.email + "? This does not send it.")) return;
    setBusy("approve:" + draft.id); setError(""); setNotice("");
    try {
      const response = await fetch("/api/drafts/approve", {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ draftId: draft.id, prospectId: prospect.id })
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Could not approve this draft.");
      await loadDashboard();
      setNotice("Draft approved and recorded. It has not been sent.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Approval failed.");
    } finally { setBusy(""); }
  }

  if (loading) return <main className="tg-shell"><div className="tg-loading"><div className="tg-mark">OA</div><h1>Outreach Agent</h1><p>Securing your Telegram session…</p></div></main>;

  if (needsLink) return (
    <main className="tg-shell">
      <section className="tg-error">
        <div className="tg-mark">OA</div>
        <p className="tg-eyebrow">SECURE TELEGRAM SETUP</p>
        <h1>Connect your Outreach Agent account</h1>
        <p>{registerMode ? "Create a new Outreach Agent account with any valid email address, including Outlook or Gmail. No invitation or personal Supabase access is required." : "Sign in to an existing Outreach Agent account, or create a new one. New users automatically receive their own private workspace."}</p>
        <div className="tg-connect-actions" aria-label="Alternative sign-in methods">
          <button className="tg-secondary" type="button" disabled={registerBusy || linkBusy} onClick={() => signInWithProvider("azure")}>Continue with Microsoft</button>
          <button className="tg-secondary" type="button" disabled={registerBusy || linkBusy} onClick={() => signInWithProvider("google")}>Continue with Google</button>
        </div>
        <p className="tg-note">Social sign-in uses your Microsoft or Google account. No Supabase organisation membership is required.</p>
        <form className="tg-form" onSubmit={registerMode ? registerAccount : linkTelegramAccount}>
          <label>Email address<input type="email" autoComplete="username" required value={linkEmail} onChange={(event) => setLinkEmail(event.target.value)} placeholder="you@example.com" /></label>
          <label>Password<input type="password" autoComplete={registerMode ? "new-password" : "current-password"} required minLength={8} value={linkPassword} onChange={(event) => setLinkPassword(event.target.value)} placeholder={registerMode ? "Create a password (8+ characters)" : "Your account password"} /></label>
          {workspaceOptions.length > 0 && <label>Workspace<select required value={selectedWorkspace} onChange={(event) => setSelectedWorkspace(event.target.value)}>{workspaceOptions.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name} · {workspace.role}</option>)}</select></label>}
          {linkMessage && <p className="tg-note" role="alert">{linkMessage}</p>}
          <button className="tg-primary" type="submit" disabled={linkBusy || registerBusy}>{registerMode ? (registerBusy ? "Creating account…" : "Create account") : (linkBusy ? "Verifying and connecting…" : workspaceOptions.length ? "Connect selected workspace" : "Sign in and connect")}</button>
        </form>
        <button className="tg-primary" type="button" disabled={linkBusy || registerBusy} onClick={() => linkTelegramAccount()}>Finish connecting signed-in account</button>
        <button className="tg-secondary" type="button" onClick={() => { setRegisterMode((current) => !current); setLinkMessage(""); }}>{registerMode ? "I already have an account — sign in" : "New to Outreach Agent? Create an account"}</button>
        <p className="tg-note">Your password is verified by Supabase and is never sent to the Telegram bot. New accounts must verify their email before connecting. Each new user receives a separate private workspace. No emails are sent by the bot.</p>
        <button className="tg-secondary" onClick={() => window.Telegram?.WebApp?.close()}>Close Mini App</button>
      </section>
    </main>
  );

  if (error && !dashboard) return (
    <main className="tg-shell"><section className="tg-error"><div className="tg-mark">OA</div><p className="tg-eyebrow">TELEGRAM WORKSPACE</p><h1>Unable to open your workspace</h1><p>{error}</p><button className="tg-primary" onClick={() => window.Telegram?.WebApp?.close()}>Close Mini App</button></section></main>
  );

  if (!dashboard) return <main className="tg-shell"><section className="tg-error"><p>{error || "Workspace unavailable."}</p></section></main>;

  return (
    <main className="tg-shell">
      <header className="tg-header">
        <div className="tg-brand"><div className="tg-mark">OA</div><div><b>Outreach Agent</b><span>Telegram workspace</span></div></div>
        <button className="tg-logout" onClick={logout} disabled={loggingOut}>{loggingOut ? "Signing out…" : "Sign out"}</button>
      </header>
      <section className="tg-welcome">
        <p className="tg-eyebrow">YOUR WORKSPACE · {dashboard.workspace.role.toUpperCase()}</p>
        <h1>Make every conversation count.</h1>
        <p>Research, organize prospects and review outreach drafts from Telegram.</p>
      </section>
      {(error || notice) && <section className={error ? "tg-message tg-message-error" : "tg-message"} role={error ? "alert" : "status"}>{error || notice}<button onClick={() => { setError(""); setNotice(""); }} aria-label="Dismiss">×</button></section>}
      <nav className="tg-tabs" aria-label="Workspace sections">
        {(["Overview", "Campaigns", "Prospects", "Approvals", "Research", "Mailboxes"] as View[]).map((item) => <button key={item} className={view === item ? "active" : ""} onClick={() => setView(item)}>{item}</button>)}
        <button onClick={() => window.location.assign("/mini-app/project-bezos")}>PROJECT BEZOS</button>
      </nav>

      {view === "Overview" && <>
        <section className="tg-stats">
          <article><span>Campaigns</span><b>{dashboard.summary.campaigns}</b></article>
          <article><span>Prospects</span><b>{dashboard.summary.prospects}</b></article>
          <article><span>Awaiting review</span><b>{dashboard.summary.awaitingApproval}</b></article>
          <article><span>Approved drafts</span><b>{dashboard.summary.approvedUnsent}</b></article>
        </section>
        <section className="tg-panel">
          <div className="tg-panel-head"><h2>Recent campaigns</h2><button onClick={() => setView("Campaigns")}>View all</button></div>
          {campaigns.slice(0, 4).map((campaign) => <div className="tg-list-row" key={campaign.id}><div><b>{campaign.name}</b><span>{campaign.topic || campaign.goal || "No campaign description"}</span></div><small>{campaign.status}</small></div>)}
          {!campaigns.length && <p className="tg-empty">Your campaigns will appear here.</p>}
        </section>
        <section className="tg-panel"><div className="tg-panel-head"><h2>Needs your attention</h2><button onClick={() => setView("Approvals")}>Review queue</button></div>
          {drafts.filter((draft) => draft.status === "pending").slice(0, 3).map((draft) => <div className="tg-list-row" key={draft.id}><div><b>{draft.subject}</b><span>{prospects.find((p) => p.id === draft.prospect_id)?.company || "Prospect"} · Awaiting approval</span></div><small>Draft</small></div>)}
          {!drafts.some((draft) => draft.status === "pending") && <p className="tg-empty">No drafts are waiting for approval.</p>}
        </section>
        <section className="tg-panel"><h2>Recent activity</h2>
          {dashboard.activities.map((activity) => <div className="tg-activity-row" key={activity.id}><div><b>{activity.detail || activity.type.replaceAll("_", " ")}</b><span>{activity.type.replaceAll("_", " ")}</span></div><time>{new Date(activity.created_at).toLocaleDateString()}</time></div>)}
          {!dashboard.activities.length && <p className="tg-empty">Activity will appear here as your team works.</p>}
        </section>
        <section className="tg-panel"><h2>Selected sender</h2>{selectedMailbox ? <div className="tg-list-row"><div><b>{selectedMailbox.email}</b><span>{selectedMailbox.provider.toUpperCase()} · connected</span></div><small>Selected</small></div> : <><p className="tg-empty">Connect your own mailbox to create outreach drafts.</p><button className="tg-primary" onClick={() => setView("Mailboxes")}>Connect mailbox</button></>}</section>
      </>}

      {view === "Campaigns" && <section className="tg-panel"><h2>Create a campaign</h2>
        <form className="tg-form" onSubmit={createCampaign}>
          <label>Campaign name<input required maxLength={120} value={campaignForm.name} onChange={(event) => setCampaignForm({ ...campaignForm, name: event.target.value })} placeholder="e.g. Q1 partnership outreach" /></label>
          <label>Topic<input maxLength={240} value={campaignForm.topic} onChange={(event) => setCampaignForm({ ...campaignForm, topic: event.target.value })} placeholder="What is this outreach about?" /></label>
          <label>Goal<textarea maxLength={1000} rows={3} value={campaignForm.goal} onChange={(event) => setCampaignForm({ ...campaignForm, goal: event.target.value })} placeholder="What outcome are you looking for?" /></label>
          <label>Target audience<input maxLength={500} value={campaignForm.audience} onChange={(event) => setCampaignForm({ ...campaignForm, audience: event.target.value })} placeholder="Who should this campaign reach?" /></label>
          <button className="tg-primary" disabled={!!busy}>{busy === "campaign-create" ? "Creating…" : "Create campaign"}</button>
        </form>
        <h2 className="tg-subheading">Your campaigns</h2>{campaigns.map((campaign) => <div className="tg-list-row" key={campaign.id}><div><b>{campaign.name}</b><span>{campaign.topic || campaign.goal || "No description"}</span></div><small>{campaign.status}</small></div>)}{!campaigns.length && <p className="tg-empty">No campaigns yet.</p>}
      </section>}

      {view === "Prospects" && <section className="tg-panel"><h2>Add a prospect</h2>
        <label className="tg-field">Campaign<select value={selectedCampaign} onChange={(event) => setSelectedCampaign(event.target.value)} required><option value="">Select campaign</option>{campaigns.map((campaign) => <option key={campaign.id} value={campaign.id}>{campaign.name}</option>)}</select></label>
        <form className="tg-form" onSubmit={createProspect}>
          <label>Full name<input required maxLength={160} value={prospectForm.name} onChange={(event) => setProspectForm({ ...prospectForm, name: event.target.value })} placeholder="Prospect name" /></label>
          <label>Company<input maxLength={160} value={prospectForm.company} onChange={(event) => setProspectForm({ ...prospectForm, company: event.target.value })} placeholder="Company" /></label>
          <label>Email address<input required type="email" value={prospectForm.email} onChange={(event) => setProspectForm({ ...prospectForm, email: event.target.value })} placeholder="name@company.com" /></label>
          <label>Why are they relevant?<textarea rows={3} maxLength={1000} value={prospectForm.reason} onChange={(event) => setProspectForm({ ...prospectForm, reason: event.target.value })} placeholder="Use verified context only." /></label>
          <button className="tg-primary" disabled={!!busy || !selectedCampaign}>{busy === "prospect-create" ? "Adding…" : "Add prospect"}</button>
        </form>
        <h2 className="tg-subheading">Prospects</h2>
        {visibleProspects.map((prospect) => <div className="tg-list-row tg-prospect" key={prospect.id}><div><b>{prospect.name}</b><span>{prospect.company || prospect.email} · {prospect.email}</span></div><button className="tg-small-action" disabled={!!busy || !selectedCampaign || !selectedMailbox} onClick={() => generateDraft(prospect)}>{busy === "generate:" + prospect.id ? "Working…" : "Generate draft"}</button></div>)}
        {!visibleProspects.length && <p className="tg-empty">{selectedCampaign ? "No prospects in this campaign yet." : "Create a campaign and select it to view prospects."}</p>}
        {!selectedMailbox && <p className="tg-note">Connect and select your mailbox in Mailboxes to generate drafts.</p>}
      </section>}

      {view === "Approvals" && <section className="tg-panel"><h2>Draft review & approval</h2><p className="tg-note">Approving records your decision for this exact recipient, message and sender. Approval does not send email. Sending remains disabled.</p>
        {drafts.map((draft) => { const prospect = prospects.find((item) => item.id === draft.prospect_id); return <article className="tg-draft" key={draft.id}>
          <div className="tg-draft-meta"><b>{draft.subject}</b><small>{prospect?.company || prospect?.name || "Prospect"} · {prospect?.email || "No recipient"} · {draft.status}</small></div>
          <p>{draft.body}</p>
          {draft.status === "pending" && <button className="tg-primary tg-approve" disabled={!!busy || !prospect} onClick={() => approveDraft(draft)}>{busy === "approve:" + draft.id ? "Approving…" : "Approve draft (does not send)"}</button>}
          {draft.status === "approved" && <p className="tg-approved-label">Approved · Not sent</p>}
        </article>; })}
        {!drafts.length && <p className="tg-empty">No unsent drafts.</p>}
      </section>}

      {view === "Research" && <section className="tg-panel"><h2>Company research</h2>{research.map((company) => <div className="tg-list-row" key={company.id}><div><b>{company.company_name}</b><span>{company.industry || company.website || "Details pending"}</span></div><small>{company.research_status.replaceAll("_", " ")}</small></div>)}{!research.length && <p className="tg-empty">No company research yet.</p>}</section>}

      {view === "Mailboxes" && <section className="tg-panel"><h2>Your connected mailboxes</h2><p className="tg-note">Connect your own Gmail or Outlook account. Provider authorization returns to this Telegram Mini App. Connecting a mailbox never sends email.</p>
        <div className="tg-connect-actions"><button className="tg-primary" disabled={!!busy} onClick={() => connectMailbox("gmail")}>{busy === "gmail" ? "Opening Google…" : "Connect Gmail"}</button><button className="tg-secondary" disabled={!!busy} onClick={() => connectMailbox("outlook")}>{busy === "outlook" ? "Opening Microsoft…" : "Connect Outlook"}</button></div>
        {mailboxes.map((mailbox) => <article className="tg-mailbox" key={mailbox.id}><div><b>{mailbox.email}</b><span>{mailbox.provider.toUpperCase()} · {mailbox.active ? "Active" : "Disconnected"}</span></div><div className="tg-mailbox-actions">{mailbox.selected ? <small>Selected sender</small> : mailbox.active && <button className="tg-small-action" disabled={!!busy} onClick={() => mailboxAction(mailbox, "select")}>Select</button>}<button className="tg-small-action tg-danger-action" disabled={!!busy} onClick={() => mailboxAction(mailbox, "disconnect")}>Disconnect</button></div></article>)}
        {!mailboxes.length && <p className="tg-empty">No mailbox connected yet.</p>}
        <p className="tg-note">Email sending is still disabled. Every message must pass human approval before any future send capability is enabled.</p>
      </section>}

      <footer className="tg-footer">Telegram Mini App only · Human approval required · Sending disabled</footer>
    </main>
  );
}
