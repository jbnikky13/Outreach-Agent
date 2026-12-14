"use client";

import { ensureProjectBezosTelegramSession } from "./telegram-session";
import { useEffect, useState } from "react";

type SearchResult = { title: string; url: string; content: string; score: number };
type Company = { id: string; company_name: string; website: string | null; industry: string | null; headquarters: string | null; description: string | null; contact_email: string | null; contact_page_url: string | null; source_urls: string[]; research_status: string; created_at: string };
type Contract = { id: string; company_name: string; title: string; service_category: string; contract_type: string; location: string | null; summary: string | null; source_url: string; status: string; qualification_notes: string | null; created_at: string };
type ContactForm = { id: string; company_research_id: string; form_url: string; purpose: string; proposed_values: Record<string,string>; field_hints: {field:string;valueKey:string;confidence:string}[]; status: string; created_at: string };
type Profile = { businessName:string; contactName:string; email:string; phone:string; services:string; operatingArea:string; capabilityNotes:string };
const emptyProfile: Profile = { businessName:"", contactName:"", email:"", phone:"", services:"", operatingArea:"", capabilityNotes:"" };
const services = ["Offshore support vessel charter","Tugboats and barges","Marine logistics and crew transfer","Ship chandling and marine supplies","Port and terminal support","Vessel maintenance and repair","Mooring and towing","Diving and subsea support","Marine equipment procurement","Crew supply and manning","Waste management and environmental services","General marine support"];
const statuses = ["new","monitoring","qualified","not_qualified","proposal_preparing","submitted","won","lost","closed"];
const statusLabel = (value:string) => value.replace(/_/g," ").replace(/\\b\\w/g,c=>c.toUpperCase());
const makeMessage = (company:string,p:Profile) => {
  const serviceText = p.services.trim() || "[ADD ONLY THE MARINE SERVICES YOU CAN DELIVER OR ARRANGE]";
  const areaText = p.operatingArea.trim() || "[ADD VERIFIED OPERATING LOCATIONS]";
  const sender = p.contactName.trim() || "[YOUR NAME]";
  const business = p.businessName.trim() || "[YOUR BUSINESS NAME]";
  const notes = p.capabilityNotes.trim();
  return "Hello " + company + " Procurement / Marine Operations Team,\\n\\n" +
    "I am contacting you on behalf of " + business + " to enquire about your supplier registration process and potential opportunities to support your marine operations.\\n\\n" +
    "Services we can discuss: " + serviceText + ".\\n" +
    "Operating coverage: " + areaText + "." +
    (notes ? "\\nAdditional verified capability details: " + notes + "." : "") +
    "\\n\\nCould you please direct us to the appropriate procurement or vendor-registration contact and advise how prospective marine service providers can be considered for upcoming requirements?\\n\\n" +
    "Kind regards,\\n" + sender + "\\n" + business +
    (p.email.trim() ? "\\n" + p.email.trim() : "\\n[YOUR BUSINESS EMAIL]") +
    (p.phone.trim() ? "\\n" + p.phone.trim() : "\\n[YOUR BUSINESS PHONE]");
};

export default function ProjectBezosMarinePage() {
  const [mode,setMode] = useState<"companies"|"contracts">("companies");
  const [service,setService] = useState("Offshore support vessel charter");
  const [location,setLocation] = useState("Nigeria and Gulf of Guinea");
  const [keywords,setKeywords] = useState("Port Harcourt, Rivers State, Lagos, Bonny, Onne");
  const [results,setResults] = useState<SearchResult[]>([]);
  const [companies,setCompanies] = useState<Company[]>([]);
  const [contracts,setContracts] = useState<Contract[]>([]);
  const [contactForms,setContactForms] = useState<ContactForm[]>([]);
  const [profile,setProfile] = useState<Profile>(emptyProfile);
  const [profileReady,setProfileReady] = useState(false);
  const [busy,setBusy] = useState("");
  const [error,setError] = useState("");
  const [notice,setNotice] = useState("");
  const [queryUsed,setQueryUsed] = useState("");
  const [companyNames,setCompanyNames] = useState<Record<string,string>>({});
  const [companyWebsites,setCompanyWebsites] = useState<Record<string,string>>({});
  const [contactPages,setContactPages] = useState<Record<string,string>>({});
  const [formUrls,setFormUrls] = useState<Record<string,string>>({});
  const [contractStatuses,setContractStatuses] = useState<Record<string,string>>({});
  const [contractNotes,setContractNotes] = useState<Record<string,string>>({});
  const [editedForms,setEditedForms] = useState<Record<string,Record<string,string>>>({});

  useEffect(()=> {
    try {
      const saved = localStorage.getItem("project-bezos-marine-profile-v1");
      if(saved) setProfile({...emptyProfile,...JSON.parse(saved)});
    } catch {}
    setProfileReady(true);
  },[]);
  useEffect(()=> {
    if(profileReady) {
      try { localStorage.setItem("project-bezos-marine-profile-v1",JSON.stringify(profile)); } catch {}
    }
  },[profile,profileReady]);

  async function load() {
    const response = await fetch("/api/telegram/marine-opportunities",{cache:"no-store"});
    const data = await response.json();
    if(!response.ok) throw new Error(data.error || "Could not load Project Bezos.");
    setCompanies(data.companies || []);
    setContracts(data.contracts || []);
    setContactForms(data.contactForms || []);
    setFormUrls(old=> {
      const next={...old};
      for(const company of (data.companies || [])) if(!next[company.id] && company.contact_page_url) next[company.id]=company.contact_page_url;
      return next;
    });
  }
  useEffect(()=> {
    ensureProjectBezosTelegramSession().then(load)
      .catch(cause=>setError(cause instanceof Error?cause.message:"Could not authenticate Project Bezos."));
  },[]);

  async function search() {
    setBusy("search");setError("");setNotice("");setResults([]);
    try {
      const response=await fetch("/api/telegram/marine-opportunities",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"search",mode,service,location,keywords})});
      const data=await response.json();
      if(!response.ok) throw new Error(data.error || "Search failed.");
      setResults(data.results || []);setQueryUsed(data.query || "");
      setNotice((data.count || 0)+" web results found. Treat each as an unverified lead until its original source is checked.");
    } catch(cause) {setError(cause instanceof Error?cause.message:"Marine search failed.");}
    finally {setBusy("");}
  }

  async function saveCompany(result:SearchResult) {
    const name=(companyNames[result.url] || result.title.split(/\\s[|–—-]\\s/)[0]).trim();
    setBusy("save:"+result.url);setError("");setNotice("");
    try {
      const response=await fetch("/api/telegram/marine-opportunities",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"save_company",companyName:name,website:companyWebsites[result.url]||"",sourceUrl:result.url,summary:result.content,industry:service,location,query:queryUsed,contactPageUrl:contactPages[result.url]||""})});
      const data=await response.json();if(!response.ok) throw new Error(data.error || "Could not save company.");
      await load();setNotice(data.alreadySaved?"This company is already in your prospect list.":"Company prospect saved. Add or confirm its contact form URL below.");
    } catch(cause) {setError(cause instanceof Error?cause.message:"Could not save company.");}
    finally {setBusy("");}
  }

  async function saveContract(result:SearchResult) {
    const name=(companyNames[result.url] || "").trim();
    if(!name) {setError("Enter the buyer or contracting company after checking the source.");return;}
    setBusy("save:"+result.url);setError("");setNotice("");
    try {
      const response=await fetch("/api/telegram/marine-opportunities",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"save_contract",companyName:name,title:result.title,sourceUrl:result.url,summary:result.content,service,location,query:queryUsed,sourceTitle:result.title})});
      const data=await response.json();if(!response.ok) throw new Error(data.error || "Could not save contract lead.");
      await load();setNotice("Contract lead saved. Verify buyer, deadline, scope and eligibility before qualifying it.");
    } catch(cause) {setError(cause instanceof Error?cause.message:"Could not save contract lead.");}
    finally {setBusy("");}
  }

  async function prepareContactForm(company:Company) {
    const formUrl=(formUrls[company.id] || company.contact_page_url || "").trim();
    if(!/^https:\\/\\//i.test(formUrl)) {setError("Enter the company's verified HTTPS contact or supplier form URL first.");return;}
    if(!profile.businessName.trim() || !profile.contactName.trim()) {setError("Complete your business name and contact name in the Business profile before preparing a contact form.");return;}
    const subject="Marine services enquiry and supplier registration — "+company.company_name;
    const message=makeMessage(company.company_name,profile);
    const values={full_name:profile.contactName,business_name:profile.businessName,email:profile.email,phone:profile.phone,subject,message,services:profile.services,operating_area:profile.operatingArea,capability_notes:profile.capabilityNotes};
    const hints=[
      {field:"Your name / Contact name",valueKey:"full_name",confidence:"high"},
      {field:"Company / Organisation",valueKey:"business_name",confidence:"high"},
      {field:"Email",valueKey:"email",confidence:"high"},
      {field:"Phone",valueKey:"phone",confidence:"high"},
      {field:"Subject",valueKey:"subject",confidence:"high"},
      {field:"Message / Enquiry",valueKey:"message",confidence:"high"}
    ];
    setBusy("form:"+company.id);setError("");setNotice("");
    try {
      const response=await fetch("/api/telegram/marine-opportunities",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"prepare_contact_form",companyResearchId:company.id,formUrl,purpose:"Introduce marine services and request the company's procurement or supplier-registration process.",proposedValues:values,fieldHints:hints})});
      const data=await response.json();if(!response.ok) throw new Error(data.error || "Could not prepare contact form.");
      await load();setNotice("Contact-form draft prepared. Review every field and manually enter it on the company's official form.");
    } catch(cause) {setError(cause instanceof Error?cause.message:"Could not prepare contact form.");}
    finally {setBusy("");}
  }

  async function copyValue(value:string) {
    try {
      await navigator.clipboard.writeText(value);
      setNotice("Copied. Return to the company's form and paste the value.");
    } catch {
      setError("Clipboard access was blocked. Select and copy the text manually.");
    }
  }

  async function updateContactForm(form:ContactForm,status:string) {
    const values=editedForms[form.id] || form.proposed_values;
    setBusy("contact:"+form.id);setError("");setNotice("");
    try {
      const response=await fetch("/api/telegram/marine-opportunities",{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"update_contact_form",id:form.id,status,proposedValues:values})});
      const data=await response.json();if(!response.ok) throw new Error(data.error || "Could not update draft.");
      await load();setNotice(status==="approved_for_manual_entry"?"Draft marked ready for your manual entry. Nothing was submitted.":"Contact-form draft updated.");
    } catch(cause) {setError(cause instanceof Error?cause.message:"Could not update contact-form draft.");}
    finally {setBusy("");}
  }

  async function updateContract(item:Contract) {
    setBusy("status:"+item.id);setError("");setNotice("");
    try {
      const response=await fetch("/api/telegram/marine-opportunities",{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:item.id,status:contractStatuses[item.id]||item.status,qualificationNotes:contractNotes[item.id]??item.qualification_notes??""})});
      const data=await response.json();if(!response.ok) throw new Error(data.error || "Could not update contract lead.");
      await load();setNotice("Contract pipeline updated.");
    } catch(cause) {setError(cause instanceof Error?cause.message:"Could not update contract lead.");}
    finally {setBusy("");}
  }

  return <main className="tg-shell">
    <header className="tg-header"><div className="tg-brand"><div className="tg-mark">PB</div><div><b>PROJECT BEZOS</b><span>Marine company contact-form assistant</span></div></div><span className="tg-note">Nigeria · Gulf of Guinea</span></header>
    <section className="tg-welcome"><p className="tg-eyebrow">MARINE BUSINESS DEVELOPMENT</p><h1>Find a company. Prepare its contact form.</h1><p>Search for marine companies, save their official contact or procurement pages, then prepare tailored form answers from your business profile. Review and enter everything yourself.</p></section>
    {(error||notice)&&<section className={error?"tg-message tg-message-error":"tg-message"} role={error?"alert":"status"}>{error||notice}<button onClick={()=>{setError("");setNotice("");}} aria-label="Dismiss">×</button></section>}

    <section className="tg-panel">
      <div className="tg-panel-head"><h2>Your marine business profile</h2><span className="tg-note">Saved on this device</span></div>
      <p className="tg-note">Only enter facts you can stand behind. These details are reused in contact-form drafts and are not sent anywhere by Project Bezos.</p>
      <div className="tg-form">
        <label>Business / trading name<input value={profile.businessName} onChange={e=>setProfile(p=>({...p,businessName:e.target.value}))} placeholder="Your registered or trading business name"/></label>
        <label>Your name<input value={profile.contactName} onChange={e=>setProfile(p=>({...p,contactName:e.target.value}))} placeholder="Name of the person making the enquiry"/></label>
        <label>Business email<input type="email" value={profile.email} onChange={e=>setProfile(p=>({...p,email:e.target.value}))} placeholder="name@company.com"/></label>
        <label>Business phone<input value={profile.phone} onChange={e=>setProfile(p=>({...p,phone:e.target.value}))} placeholder="+234…"/></label>
        <label>Marine services you can actually deliver or arrange<textarea rows={3} value={profile.services} onChange={e=>setProfile(p=>({...p,services:e.target.value}))} placeholder="List only confirmed services, capabilities or services you can arrange through partners."/></label>
        <label>Verified operating locations<input value={profile.operatingArea} onChange={e=>setProfile(p=>({...p,operatingArea:e.target.value}))} placeholder="e.g. Port Harcourt, Onne, Bonny…"/></label>
        <label>Additional verified capabilities (optional)<textarea rows={2} value={profile.capabilityNotes} onChange={e=>setProfile(p=>({...p,capabilityNotes:e.target.value}))} placeholder="Equipment, partnerships, registrations or capacity you can substantiate."/></label>
      </div>
    </section>

    <section className="tg-panel">
      <div className="tg-panel-head"><h2>Find companies and procurement opportunities</h2></div>
      <div className="tg-tabs"><button type="button" className={mode==="companies"?"active":""} onClick={()=>{setMode("companies");setResults([]);}}>Find companies</button><button type="button" className={mode==="contracts"?"active":""} onClick={()=>{setMode("contracts");setResults([]);}}>Find tenders & contracts</button></div>
      <div className="tg-form">
        <label>Marine service category<select value={service} onChange={e=>setService(e.target.value)}>{services.map(item=><option key={item} value={item}>{item}</option>)}</select></label>
        <label>Target geography<input value={location} onChange={e=>setLocation(e.target.value)}/></label>
        <label>Additional search terms<input value={keywords} onChange={e=>setKeywords(e.target.value)} placeholder="Ports, operators, locations, vessel type…"/></label>
        <button className="tg-primary" type="button" disabled={!!busy||!service.trim()||!location.trim()} onClick={search}>{busy==="search"?"Searching the web…":mode==="companies"?"Search marine companies":"Search tenders and contracts"}</button>
      </div>
      <p className="tg-note">Search results are unverified leads. Confirm company identity and official contact URLs on the source website.</p>
      {queryUsed&&<details className="tg-note"><summary>Search query used</summary><p>{queryUsed}</p></details>}
      {results.map(result=><article className="tg-result" key={result.url}>
        <div className="tg-result-head"><b>{result.title}</b><small>Relevance {Math.round(result.score*100)}%</small></div><p>{result.content||"No source excerpt supplied."}</p><a href={result.url} target="_blank" rel="noreferrer">Open original source</a>
        {mode==="contracts"?<label className="tg-field">Buyer / contracting company<input value={companyNames[result.url]??""} onChange={e=>setCompanyNames(old=>({...old,[result.url]:e.target.value}))} placeholder="Confirm the buyer from the source"/></label>:<>
          <label className="tg-field">Official company website (optional)<input type="url" value={companyWebsites[result.url]??""} onChange={e=>setCompanyWebsites(old=>({...old,[result.url]:e.target.value}))} placeholder="https://company.com"/></label>
          <label className="tg-field">Official contact / supplier form URL<input type="url" value={contactPages[result.url]??""} onChange={e=>setContactPages(old=>({...old,[result.url]:e.target.value}))} placeholder="https://company.com/contact"/></label>
        </>}
        <button className="tg-small-action" type="button" disabled={!!busy} onClick={()=>mode==="companies"?saveCompany(result):saveContract(result)}>{busy==="save:"+result.url?"Saving…":mode==="companies"?"Save company for contact-form preparation":"Save contract lead"}</button>
      </article>)}
      {!results.length&&<p className="tg-empty">Search to find marine companies and their public contact or procurement pages.</p>}
    </section>

    <section className="tg-panel">
      <h2>Company prospects · {companies.length}</h2><p className="tg-note">Add the official contact form URL, then prepare a reusable, editable form draft for each company.</p>
      {companies.map(company=><article className="tg-pipeline-item" key={company.id}>
        <b>{company.company_name}</b><span>{company.industry||"Marine services"} · {company.headquarters||"Location not confirmed"} · {statusLabel(company.research_status)}</span>
        {company.description&&<p>{company.description}</p>}
        {company.website&&<a href={company.website} target="_blank" rel="noreferrer">Company website</a>}
        {(company.source_urls||[]).map(url=><a key={url} href={url} target="_blank" rel="noreferrer">Research source</a>)}
        <label className="tg-field">Official contact / procurement form URL<input type="url" value={formUrls[company.id]??company.contact_page_url??""} onChange={e=>setFormUrls(old=>({...old,[company.id]:e.target.value}))} placeholder="Open the official site and paste its contact form URL"/></label>
        <button className="tg-small-action" type="button" disabled={!!busy} onClick={()=>prepareContactForm(company)}>{busy==="form:"+company.id?"Preparing…":"Prepare this company's contact form"}</button>
      </article>)}
      {!companies.length&&<p className="tg-empty">No company prospects saved yet.</p>}
    </section>

    <section className="tg-panel">
      <h2>Prepared contact forms · {contactForms.length}</h2><p className="tg-note">Edit each value, copy it into the matching field on the company's official website, and submit there yourself. Project Bezos never clicks Submit.</p>
      {contactForms.map(form=>{
        const values=editedForms[form.id]||form.proposed_values||{};
        return <article className="tg-result" key={form.id}>
          <div className="tg-result-head"><b>{companies.find(c=>c.id===form.company_research_id)?.company_name||"Company contact form"}</b><small>{statusLabel(form.status)}</small></div>
          <a href={form.form_url} target="_blank" rel="noreferrer">Open official contact form</a>
          <p className="tg-note">{form.purpose}</p>
          {Object.entries(values).map(([key,value])=><label className="tg-field" key={key}>{statusLabel(key)}<textarea rows={key==="message"?7:2} value={value} onChange={e=>setEditedForms(old=>({...old,[form.id]:{...values,[key]:e.target.value}}))}/><button className="tg-small-action" type="button" onClick={()=>copyValue(value)}>Copy {statusLabel(key)}</button></label>)}
          <div className="tg-actions"><button className="tg-small-action" type="button" disabled={!!busy} onClick={()=>updateContactForm(form,"needs_review")}>Save edits</button><button className="tg-small-action" type="button" disabled={!!busy} onClick={()=>updateContactForm(form,"approved_for_manual_entry")}>Mark ready for manual entry</button></div>
          <p className="tg-note">No form has been submitted. Check every field, the recipient, and the claims before submitting on the company website.</p>
        </article>;
      })}
      {!contactForms.length&&<p className="tg-empty">Your contact-form drafts will appear here after you prepare one from a saved company.</p>}
    </section>

    <section className="tg-panel">
      <h2>Contract pipeline · {contracts.length}</h2><p className="tg-note">Track tender and subcontract leads separately from your company contact-form workflow.</p>
      {contracts.map(item=><article className="tg-pipeline-item" key={item.id}>
        <b>{item.title}</b><span>{item.company_name} · {item.service_category} · {statusLabel(item.contract_type)} · {item.location||"Location not supplied"}</span>
        {item.summary&&<p>{item.summary}</p>}<a href={item.source_url} target="_blank" rel="noreferrer">Open evidence source</a>
        <label className="tg-field">Pipeline status<select value={contractStatuses[item.id]||item.status} onChange={e=>setContractStatuses(old=>({...old,[item.id]:e.target.value}))}>{statuses.map(status=><option key={status} value={status}>{statusLabel(status)}</option>)}</select></label>
        <label className="tg-field">Qualification notes<textarea rows={2} value={contractNotes[item.id]??item.qualification_notes??""} onChange={e=>setContractNotes(old=>({...old,[item.id]:e.target.value}))} placeholder="Scope fit, vendor requirements, deadline, capacity, risks…"/></label>
        <button className="tg-small-action" type="button" disabled={!!busy} onClick={()=>updateContract(item)}>Save pipeline update</button>
      </article>)}
      {!contracts.length&&<p className="tg-empty">No contract leads saved yet.</p>}
    </section>
    <footer className="tg-footer">Project Bezos · Contact-form drafts only · No automatic submissions, emails, bids or vendor registrations.</footer>
  </main>;
}
