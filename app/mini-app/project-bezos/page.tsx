"use client";

import { ensureProjectBezosTelegramSession } from "./telegram-session";
import GoogleMapsDiscoveryPanel from "./google-maps-discovery";
import { buildMarineContactDraft } from "../../../lib/project-bezos/contact-form-draft";
import { cleanMarineText } from "../../../lib/server/marine-discovery";
import { useEffect, useState } from "react";

type SearchResult = { title: string; url: string; content: string; score: number; id?: string; companyName?: string; website?: string; contactUrl?: string | null; submissionMode?: string; submissionReason?: string; formFieldCount?: number };
type Company = { id: string; company_name: string; website: string | null; industry: string | null; headquarters: string | null; description: string | null; contact_email: string | null; contact_page_url: string | null; source_urls: string[]; research_status: string; contact_channels?: {official_verified?:boolean}; created_at: string };
type Contract = { id: string; company_name: string; title: string; service_category: string; contract_type: string; location: string | null; summary: string | null; source_url: string; status: string; qualification_notes: string | null; created_at: string };
type ContactForm = { id: string; company_research_id: string; form_url: string; purpose: string; proposed_values: Record<string,string>; field_hints: {field:string;valueKey:string;confidence:string;name?:string;type?:string;required?:boolean;options?:string[];formAction?:string|null;method?:"GET"|"POST"|null;submissionMode?:"direct"|"manual"|"no_form";reason?:string}[]; status: string; created_at: string };
type Profile = { businessName:string; website:string; industry:string; contactName:string; country:string; streetAddress:string; city:string; state:string; zipCode:string; email:string; phone:string; inquiryMessage:string; operatingArea:string };
const emptyProfile: Profile = { businessName:"", website:"", industry:"", contactName:"", country:"", streetAddress:"", city:"", state:"", zipCode:"", email:"", phone:"", inquiryMessage:"Hello,\nWe would love to procure your services for an upcoming project.\n\nCould you share your current availability and general pricing, or let us know a good time for a quick introductory call?", operatingArea:"" };
const sectors = ["All manufacturing sectors","Pharmaceuticals and medical products","Food and beverage processing","Chemicals and petrochemicals","Plastics and rubber","Textiles and apparel","Electronics and electrical equipment","Automotive and components","Building materials and cement","Machinery and industrial equipment","Metals and fabrication","Packaging and paper","Consumer goods and household products","Agriculture and agro-processing","Marine services: All marine services","Marine services: Offshore support vessel charter","Marine services: Tugboats and barges","Marine services: Marine logistics and crew transfer","Marine services: Ship chandling and marine supplies","Marine services: Port and terminal support","Marine services: Vessel maintenance and repair","Marine services: Mooring and towing","Marine services: Diving and subsea support","Marine services: Marine equipment procurement","Marine services: Crew supply and manning","Marine services: Waste management and environmental services"];
const statuses = ["new","monitoring","qualified","not_qualified","proposal_preparing","submitted","won","lost","closed"];
const statusLabel = (value:string) => value.replace(/_/g," ").replace(/\\b\\w/g,c=>c.toUpperCase());
// Show the real field label saved with the draft; fall back to the key only when no label was captured.
const fieldLabel = (form:any,key:string) => { const hint=(form.field_hints||[]).find((h:any)=>h.valueKey===key); return hint?.field && hint.field!=="__submission__" ? hint.field : statusLabel(key); };


export default function ProjectBezosPage() {
  const [mode,setMode] = useState<"companies"|"contracts">("companies");
  const [service,setService] = useState("All manufacturing sectors");
  const [location,setLocation] = useState("");
  const [keywords,setKeywords] = useState("manufacturer, factory, procurement, supplier registration");
  const [count,setCount] = useState(10);
  const [results,setResults] = useState<SearchResult[]>([]);
  const [selectedCompanyId,setSelectedCompanyId] = useState("");
  const [companies,setCompanies] = useState<Company[]>([]);
  const [contracts,setContracts] = useState<Contract[]>([]);
  const [contactForms,setContactForms] = useState<ContactForm[]>([]);
  const [profile,setProfile] = useState<Profile>(emptyProfile);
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
  // Company ids from the latest search (null = no search yet this visit). Prospects outside this list are hidden until requested.
  const [scopeIds,setScopeIds] = useState<string[]|null>(null);
  const [showAllProspects,setShowAllProspects] = useState(false);

  async function loadProfile() {
    const response = await fetch("/api/telegram/company-profile",{cache:"no-store"});
    const data = await response.json();
    if(!response.ok) throw new Error(data.error || "Could not load your company profile.");
    let saved = data.profile;
    // One-time import of an older device-only profile for existing users.
    // The database becomes authoritative after this migration succeeds.
    if(!saved) {
      try {
        const legacy = localStorage.getItem("project-bezos-marine-profile-v1");
        if(legacy) {
          const oldProfile = JSON.parse(legacy) as Partial<Profile>;
          const importResponse = await fetch("/api/telegram/company-profile",{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({
            company_name:oldProfile.businessName||"",contact_person:oldProfile.contactName||"",
            contact_email:oldProfile.email||"",contact_phone:oldProfile.phone||"",
            operating_regions:oldProfile.operatingArea||"",
          })});
          const imported = await importResponse.json();
          if(importResponse.ok) {
            saved = imported.profile;
            localStorage.removeItem("project-bezos-marine-profile-v1");
          }
        }
      } catch { /* Keep the local legacy copy if import is unavailable. */ }
    }
    if(saved) setProfile({
      businessName:saved.company_name||"", website:saved.website||"", industry:saved.industry||"",
      contactName:saved.contact_person||"", email:saved.contact_email||"", phone:saved.contact_phone||"",
      operatingArea:saved.operating_regions||saved.headquarters||"",
      country:saved.contact_country||"", streetAddress:saved.contact_street_address||"", city:saved.contact_city||"", state:saved.contact_state||"", zipCode:saved.contact_zip_code||"", inquiryMessage:saved.default_contact_message||emptyProfile.inquiryMessage
    });
  }

  async function saveProfile() {
    setBusy("profile");setError("");setNotice("");
    try {
      const response=await fetch("/api/telegram/company-profile",{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({
        company_name:profile.businessName,website:profile.website,industry:profile.industry,contact_person:profile.contactName,
        contact_email:profile.email,contact_phone:profile.phone,
        operating_regions:profile.operatingArea,manufacturing_categories:profile.industry?[profile.industry]:[],contact_country:profile.country,contact_street_address:profile.streetAddress,contact_city:profile.city,contact_state:profile.state,contact_zip_code:profile.zipCode,default_contact_message:profile.inquiryMessage
      })});
      const data=await response.json();if(!response.ok) throw new Error(data.error||"Could not save your company profile.");
      setNotice("Company profile saved to your private Telegram workspace. It will be available when you reopen the Mini App on another device.");
    } catch(cause) {setError(cause instanceof Error?cause.message:"Could not save company profile.");}
    finally {setBusy("");}
  }

  async function load() {
    const response = await fetch("/api/telegram/marine-opportunities",{cache:"no-store"});
    const data = await response.json();
    if(!response.ok) throw new Error(data.error || "Could not load Project Bezos.");
    setCompanies((data.companies || []).filter((company: Company) => company.contact_channels?.official_verified === true));
    setContracts(data.contracts || []);
    setContactForms(data.contactForms || []);
    setFormUrls(old=> {
      const next={...old};
      for(const company of (data.companies || [])) if(!next[company.id] && company.contact_page_url) next[company.id]=company.contact_page_url;
      return next;
    });
  }
  useEffect(()=> {
    ensureProjectBezosTelegramSession().then(async()=>{ await Promise.all([load(),loadProfile()]); })
      .catch(cause=>setError(cause instanceof Error?cause.message:"Could not authenticate Project Bezos."));
  },[]);

  const googleSearchQuery = mode === "companies"
    ? ["manufacturer", service !== "All manufacturing sectors" ? service : "", location, keywords, "official company website contact supplier registration"].filter(Boolean).join(" ")
    : ["tenders procurement contracts", service, location, keywords].filter(Boolean).join(" ");

  async function search() {
    setBusy("search");setError("");setNotice("");setResults([]);setScopeIds([]);setShowAllProspects(false);
    try {
      const response=await fetch("/api/telegram/marine-opportunities",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"search",mode,service,location,keywords,count})});
      const data=await response.json();
      if(!response.ok) throw new Error(data.error || "Search failed.");
      setResults(data.results || []);setQueryUsed(data.query || "");setScopeIds((data.results||[]).map((item:SearchResult)=>item.id||"").filter(Boolean));
      const d=data.diagnostics;
      setNotice(d ? `Searched ${d.searched} web results, checked ${d.candidates} companies, verified ${d.verified} of ${d.requested} requested (${d.withContactForm} with a contact form).` : (data.count || 0)+" web results found. Treat each as an unverified lead until its original source is checked.");
    } catch(cause) {setError(cause instanceof Error?cause.message:"Company search failed.");}
    finally {setBusy("");}
  }

  async function removeProspect(company:Company) {
    const confirmed = window.confirm("Remove "+company.company_name+" from your saved prospects? Its contact drafts and submission history will be retained.");
    if (!confirmed) return;
    setBusy("remove-prospect:"+company.id);setError("");setNotice("");
    try {
      const response=await fetch("/api/telegram/marine-opportunities",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"remove_company",id:company.id})});
      const data=await response.json();
      if(!response.ok) throw new Error(data.error||"Could not remove this prospect.");
      // Update the open Mini App immediately; do not reload or restart the Telegram bot.
      setCompanies(old=>old.filter(item=>item.id!==company.id));
      setScopeIds(old=>old===null?null:old.filter(id=>id!==company.id));
      if(selectedCompanyId===company.id) setSelectedCompanyId("");
      setNotice("Prospect removed. Its contact drafts and submission history were retained.");
    } catch(cause) {setError(cause instanceof Error?cause.message:"Could not remove prospect.");}
    finally {setBusy("");}
  }

  async function saveCompany(result:SearchResult) {
    const name=(companyNames[result.url] || "").trim();
    if(!name) {setError("Confirm the actual company name from its official website before saving this prospect.");return;}
    setBusy("save:"+result.url);setError("");setNotice("");
    try {
      const response=await fetch("/api/telegram/marine-opportunities",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"save_company",companyName:name,website:companyWebsites[result.url]||"",sourceUrl:result.url,summary:result.content,industry:service,location,query:queryUsed,contactPageUrl:contactPages[result.url]||""})});
      const data=await response.json();if(!response.ok) throw new Error(data.error || "Could not save company.");
      await load();setNotice(data.contactForm?"Company saved and its contact-form draft was created automatically. Review it below.":data.alreadySaved?"This company is already in your prospect list. Add a verified contact-form URL to prepare its draft.":"Company prospect saved. Add a verified contact-form URL below to create its draft.");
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
    if(!/^https:\/\//i.test(formUrl)) {setError("Enter the company's verified HTTPS contact or supplier form URL first.");return;}
    if(!profile.businessName.trim() || !profile.contactName.trim()) {setError("Complete your company name and contact person in the Company profile before preparing a contact form.");return;}
    const draft=buildMarineContactDraft(company.company_name,profile);
    const values=draft.values;
    const hints=[
      {field:"Country",valueKey:"country",confidence:"high"},
      {field:"Name",valueKey:"full_name",confidence:"high"},
      {field:"Organization",valueKey:"organization",confidence:"high"},
      {field:"Street address",valueKey:"street_address",confidence:"high"},
      {field:"City",valueKey:"city",confidence:"high"},
      {field:"State",valueKey:"state",confidence:"high"},
      {field:"ZIP code",valueKey:"zip_code",confidence:"high"},
      {field:"Phone",valueKey:"phone",confidence:"high"},
      {field:"Email",valueKey:"email",confidence:"high"},
      {field:"Message / Enquiry",valueKey:"message",confidence:"high"}
    ];
    setBusy("form:"+company.id);setError("");setNotice("");
    try {
      const response=await fetch("/api/telegram/marine-opportunities",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"prepare_contact_form",companyResearchId:company.id,formUrl,purpose:"Request information about the company's procurement or supplier-registration process.",proposedValues:values,fieldHints:hints})});
      const data=await response.json();if(!response.ok) throw new Error(data.error || "Could not prepare contact form.");
      await load();setNotice("Contact-form draft prepared. Review and edit every field, then send the exact draft to Telegram for automatic submission approval.");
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
      await load();setNotice("Contact-form draft updated.");
    } catch(cause) {setError(cause instanceof Error?cause.message:"Could not update contact-form draft.");}
    finally {setBusy("");}
  }


  async function deleteContactDraft(form:ContactForm) {
    const confirmed = window.confirm("Delete this draft? Its submission history will be retained.");
    if (!confirmed) return;
    setBusy("delete:"+form.id);setError("");setNotice("");
    try {
      const response=await fetch("/api/telegram/marine-opportunities",{method:"DELETE",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:form.id})});
      const data=await response.json();if(!response.ok) throw new Error(data.error||"Could not delete draft.");
      setEditedForms(old=>{const next={...old};delete next[form.id];return next;});
      await load();setNotice("Draft deleted. Its submission audit history was retained.");
    } catch(cause) {setError(cause instanceof Error?cause.message:"Could not delete draft.");}
    finally {setBusy("");}
  }

  async function requestTelegramApproval(form:ContactForm) {
    const values=editedForms[form.id]||form.proposed_values||{};
    setBusy("telegram:"+form.id);setError("");setNotice("");
    try {
      const response=await fetch("/api/telegram/marine-opportunities",{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"request_telegram_approval",id:form.id,proposedValues:values})});
      const data=await response.json();
      if(!response.ok) throw new Error(data.error||"Could not send this draft to Telegram for approval.");
      await load();
      setNotice(data.message||"The exact draft was sent to Telegram. Approve & Submit is available in your private bot chat when the form is compatible.");
    } catch(cause) {setError(cause instanceof Error?cause.message:"Could not request Telegram approval.");}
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

  // Prospects are hidden until a search runs or a Google Maps place is verified in this visit. Earlier saved prospects stay hidden unless requested.
  const activeIds = scopeIds ?? [];
  const visibleCompanies = showAllProspects ? companies : companies.filter(company=>activeIds.includes(company.id));
  const visibleCompanyIds = new Set(visibleCompanies.map(company=>company.id));
  const visibleContactForms = showAllProspects || scopeIds===null ? contactForms : contactForms.filter(form=>visibleCompanyIds.has(form.company_research_id));
  const hiddenCount = companies.length - visibleCompanies.length;

  return <main className="tg-shell">
    <header className="tg-header"><div className="tg-brand"><div className="tg-mark">PB</div><div><b>PROJECT BEZOS</b><span>Company contact-form assistant</span></div></div><span className="tg-note">Private Telegram workspace</span></header>
    <section className="tg-welcome"><p className="tg-eyebrow">COMPANY BUSINESS DEVELOPMENT</p><h1>Find a company. Prepare its contact form.</h1><p>Search across manufacturing and marine services, save official company contact or supplier-registration pages, then prepare tailored, editable form answers from your saved company profile. Review and enter everything yourself.</p></section>
    {(error||notice)&&<section className={error?"tg-message tg-message-error":"tg-message"} role={error?"alert":"status"}>{error||notice}<button onClick={()=>{setError("");setNotice("");}} aria-label="Dismiss">×</button></section>}

    <section className="tg-panel">
      <div className="tg-panel-head"><h2>Your company profile</h2><span className="tg-note">Saved to your private workspace</span></div>
      <p className="tg-note">Only enter facts you can stand behind. These details are reused in contact-form drafts and are not sent anywhere by Project Bezos.</p>
      <div className="tg-form">
        <label>Company / trading name<input value={profile.businessName} onChange={e=>setProfile(p=>({...p,businessName:e.target.value}))} placeholder="Your registered or trading business name"/></label>
        <label>Company website<input type="url" value={profile.website} onChange={e=>setProfile(p=>({...p,website:e.target.value}))} placeholder="https://yourcompany.com"/></label>
        <label>Industry / services offered<input value={profile.industry} onChange={e=>setProfile(p=>({...p,industry:e.target.value}))} placeholder="e.g. pharmaceuticals, food processing, plastics"/></label>
        <label>Country<input value={profile.country} onChange={e=>setProfile(p=>({...p,country:e.target.value}))} placeholder="Country"/></label>
        <label>Contact person / Name<input value={profile.contactName} onChange={e=>setProfile(p=>({...p,contactName:e.target.value}))} placeholder="Name of the person making the enquiry"/></label>
        <label>Street address<input value={profile.streetAddress} onChange={e=>setProfile(p=>({...p,streetAddress:e.target.value}))} placeholder="Street address"/></label>
        <label>City<input value={profile.city} onChange={e=>setProfile(p=>({...p,city:e.target.value}))} placeholder="City"/></label>
        <label>State<input value={profile.state} onChange={e=>setProfile(p=>({...p,state:e.target.value}))} placeholder="State / Province"/></label>
        <label>ZIP / Postal code<input value={profile.zipCode} onChange={e=>setProfile(p=>({...p,zipCode:e.target.value}))} placeholder="ZIP / Postal code"/></label>
        <label>Business email<input type="email" value={profile.email} onChange={e=>setProfile(p=>({...p,email:e.target.value}))} placeholder="name@company.com"/></label>
        <label>Business phone<input value={profile.phone} onChange={e=>setProfile(p=>({...p,phone:e.target.value}))} placeholder="+234…"/></label>
        <label>Default contact-form message<textarea rows={5} value={profile.inquiryMessage} onChange={e=>setProfile(p=>({...p,inquiryMessage:e.target.value}))} placeholder="Default inquiry message used for each company draft."/></label>
<label>Verified operating locations and target markets<input value={profile.operatingArea} onChange={e=>setProfile(p=>({...p,operatingArea:e.target.value}))} placeholder="e.g. Lagos, Port Harcourt, Nigeria, West Africa…"/></label>
<button className="tg-primary" type="button" disabled={!!busy} onClick={saveProfile}>{busy==="profile"?"Saving profile…":"Save company profile"}</button>
      </div>
    </section>

    <GoogleMapsDiscoveryPanel sector={service}
      onSearchStart={()=>{setResults([]);setQueryUsed("");setScopeIds([]);setShowAllProspects(false);setNotice("");}}
      onVerified={async(companyId,companyName)=>{setScopeIds(old=>[...(old||[]).filter(id=>id!==companyId),companyId]);await load();setNotice(companyName+" was verified from its own website. Its contact-form draft is listed below. Review and edit it before approving.");}} />

    <section className="tg-panel">
      <details>
      <summary><b>Optional: free public web search</b> <span className="tg-note">Less reliable than Google Maps. Check each result before drafting.</span></summary>
      <div className="tg-panel-head"><h2>Find companies and procurement opportunities</h2></div>
      <div className="tg-tabs"><button type="button" className={mode==="companies"?"active":""} onClick={()=>{setMode("companies");setResults([]);}}>Find companies</button><button type="button" className={mode==="contracts"?"active":""} onClick={()=>{setMode("contracts");setResults([]);}}>Find tenders & contracts</button></div>
      <div className="tg-form">
        <label>Industry / service category<select value={service} onChange={e=>setService(e.target.value)}>{sectors.map(item=><option key={item} value={item}>{item}</option>)}</select></label>
        <label>Target country or region<input value={location} onChange={e=>setLocation(e.target.value)} placeholder="e.g. Dubai, UAE"/></label>
        <label>Number of companies<input type="number" min={1} max={30} value={count} onChange={e=>setCount(Math.min(30,Math.max(1,Number(e.target.value)||1)))}/></label>
        <label>Additional search terms<input value={keywords} onChange={e=>setKeywords(e.target.value)} placeholder="Ports, operators, locations, vessel type…"/></label>
        <button className="tg-primary" type="button" disabled={!!busy||!service.trim()||!location.trim()} onClick={search}>{busy==="search"?"Searching the web…":mode==="companies"?(service.startsWith("Marine services:")?"Search marine companies":"Search manufacturers"):"Search tenders and contracts"}</button>
        <a className="tg-small-action" href={`https://www.google.com/search?q=${encodeURIComponent(googleSearchQuery)}`} target="_blank" rel="noreferrer">Open Google Search for these criteria</a>
        <p className="tg-note">Google opens separately for manual research. Results are not imported or verified automatically; add any candidate only after checking its official website and evidence.</p>
      </div>
      <p className="tg-note">Only companies that pass official-site verification appear here. Contact pages and actual form fields are inspected automatically.</p>
      {queryUsed&&<details className="tg-note"><summary>Search query used</summary><p>{queryUsed}</p></details>}
      {mode==="companies" ? <div className="pb-split">
        <div className="pb-company-list"><h3>Verified companies · {results.length}</h3>
          {results.map(result=><button type="button" key={result.url} className={selectedCompanyId===result.id?"pb-company active":"pb-company"} onClick={()=>setSelectedCompanyId(result.id||"")}>
            <b>{result.companyName||result.title}</b><small>{result.formFieldCount?result.formFieldCount+" form fields found":"No usable form found"}</small><small>{result.submissionMode==="direct"?"Compatible direct form":result.submissionMode==="manual"?"Not automatable":"No form"}</small>
          </button>)}
          {!results.length&&<p className="tg-empty">No companies passed official-site verification.</p>}
        </div>
        <div className="pb-selected">{(() => {
          const selected=results.find(item=>item.id===selectedCompanyId)||results[0];
          const form=selected?.id?contactForms.find(item=>item.company_research_id===selected.id):undefined;
          const meta=form?.field_hints.find(item=>item.field==="__submission__");
          const fields=form?.field_hints.filter(item=>item.field!=="__submission__")||[];
          const directEligible=meta?.submissionMode==="direct"&&meta?.method==="POST"&&!!meta?.formAction;
          const values=form?(editedForms[form.id]||form.proposed_values):{};
          if(!selected)return <p className="tg-empty">Select a verified company to inspect its contact draft.</p>;
          return <>
            <h3>{selected.companyName||selected.title}</h3>
            <p className="tg-note">Official website: <a href={selected.website||selected.url} target="_blank" rel="noreferrer">{selected.website||selected.url}</a></p>
            {selected.contactUrl&&<p className="tg-note"><a href={selected.contactUrl} target="_blank" rel="noreferrer">Open discovered contact form</a></p>}
            {form?<>
              <p className="tg-note">{directEligible?"Compatible same-origin form inspected. Send the exact draft to Telegram for your approval; the bot will fill and submit it automatically.":"Not currently compatible with automatic submission: "+(meta?.reason||selected.submissionReason||"No compatible form was detected.")+" The draft stays editable; no manual submission will be requested."}</p>
              {fields.map(field=><label className="tg-field" key={field.valueKey}>{field.field}{field.required?" *":""}
                {field.type==="textarea"?<textarea rows={3} value={values[field.valueKey]||""} onChange={e=>setEditedForms(old=>({...old,[form.id]:{...values,[field.valueKey]:e.target.value}}))}/>:field.type==="select"&&field.options?.length?<select value={values[field.valueKey]||""} onChange={e=>setEditedForms(old=>({...old,[form.id]:{...values,[field.valueKey]:e.target.value}}))}><option value="">Choose…</option>{field.options.map(option=><option key={option} value={option}>{option}</option>)}</select>:<input type={["email","tel","url","number"].includes(field.type||"")?field.type:"text"} value={values[field.valueKey]||""} required={field.required} onChange={e=>setEditedForms(old=>({...old,[form.id]:{...values,[field.valueKey]:e.target.value}}))}/>}
              </label>)}
              <div className="tg-actions">
                <button className="tg-small-action" type="button" disabled={!!busy} onClick={()=>updateContactForm(form,"needs_review")}>Save draft edits</button>
                {directEligible
                  ? <button className="tg-small-action" type="button" disabled={!!busy||form.status==="submitted_by_user"} onClick={()=>requestTelegramApproval(form)}>{busy==="telegram:"+form.id?"Sending to Telegram…":"Send to Telegram for approval"}</button>
                  : <button className="tg-small-action" type="button" disabled>Automatic submission not yet supported</button>}
              </div>
              <p className="tg-note">{directEligible?"After you approve the exact draft in your private Telegram chat, the bot fills and submits it. If a CAPTCHA appears, you receive a secure Live View link and can resume the same submission.":"This form is not currently compatible with automatic submission. It remains saved and editable; the bot will not ask you to submit it manually."}</p>
            </>:<p className="tg-empty">{selected.contactUrl?"Contact page found, but no compatible form was detected. This company is not eligible for automatic submission yet.":"No public contact or supplier form was found; no submission can be made."}</p>}
          </>;
        })()}</div>
      </div> : results.map(result=><article className="tg-result" key={result.url}>
        <b>{result.title}</b><p>{result.content}</p><a href={result.url} target="_blank" rel="noreferrer">Open source</a>
        <label className="tg-field">Buyer / contracting company<input value={companyNames[result.url]??""} onChange={e=>setCompanyNames(old=>({...old,[result.url]:e.target.value}))}/></label>
        <button className="tg-small-action" type="button" onClick={()=>saveContract(result)}>Save contract lead</button>
      </article>)}
      {mode==="contracts"&&!results.length&&<p className="tg-empty">Search for tenders and contracts.</p>}
      </details>
    </section>

    <section className="tg-panel">
      <h2>{showAllProspects?"All saved prospects":"Prospects from your latest search"} · {visibleCompanies.length}</h2>
      <p className="tg-note">Only records verified against an official company website are shown. Each discovered usable form receives its own draft automatically.{!showAllProspects?" Saved prospects from earlier searches are hidden.":""}</p>
      {hiddenCount>0&&<button className="tg-small-action" type="button" onClick={()=>setShowAllProspects(v=>!v)}>{showAllProspects?"Hide earlier saved prospects":`Show all ${companies.length} saved prospect${companies.length===1?"":"s"}`}</button>}
      {visibleCompanies.map(company=><article className="tg-pipeline-item" key={company.id}>
        <b>{company.company_name}</b><span>{company.industry||"Manufacturing"} · {company.headquarters||"Location not confirmed"} · {statusLabel(company.research_status)}</span>
        {company.description&&<p>{cleanMarineText(company.description,600)}</p>}
        {company.website&&<a href={company.website} target="_blank" rel="noreferrer">Company website</a>}
        {(company.source_urls||[]).map(url=><a key={url} href={url} target="_blank" rel="noreferrer">Research source</a>)}
        <label className="tg-field">Official contact / procurement form URL<input type="url" value={formUrls[company.id]??company.contact_page_url??""} onChange={e=>setFormUrls(old=>({...old,[company.id]:e.target.value}))} placeholder="Open the official site and paste its contact form URL"/></label>
        <div className="tg-actions">
          <button className="tg-small-action" type="button" disabled={!!busy} onClick={()=>prepareContactForm(company)}>{busy==="form:"+company.id?"Preparing…":"Prepare this company's contact form"}</button>
          <button className="tg-small-action" type="button" disabled={!!busy} onClick={()=>removeProspect(company)}>{busy==="remove-prospect:"+company.id?"Removing…":"Remove prospect"}</button>
        </div>
      </article>)}
      {!visibleCompanies.length&&<p className="tg-empty">{scopeIds===null?"Run a search or verify a Google Maps place to see prospects here.":companies.length?"No verified companies from your latest search. Try another search or verify a Google Maps place.":"No company prospects saved yet."}</p>}
    </section>

    <section className="tg-panel">
      <h2>Prepared contact forms · {visibleContactForms.length}</h2><p className="tg-note">Drafts are created from inspected official forms. Edit and save your answers, then send the exact version to your private Telegram chat for approval. Compatible forms are filled and submitted automatically after your approval. CAPTCHA pauses are handed back to you and then resumed by the bot; unsupported forms are clearly blocked, not routed to manual submission.</p>
      {visibleContactForms.map(form=>{
        const values=editedForms[form.id]||form.proposed_values||{};
        const submissionHint=form.field_hints?.find(hint=>hint.field==="__submission__"||hint.name==="__submission__");
        const directEligible=submissionHint?.submissionMode==="direct"&&submissionHint?.method==="POST"&&!!submissionHint?.formAction;
        return <article className="tg-result" key={form.id}>
          <div className="tg-result-head"><b>{companies.find(c=>c.id===form.company_research_id)?.company_name||"Company contact form"}</b><small>{statusLabel(form.status)}</small></div>
          <a href={form.form_url} target="_blank" rel="noreferrer">Open official contact form</a>
          <p className="tg-note">{form.purpose}</p>
          {Object.entries(values).map(([key,value])=><label className="tg-field" key={key}>{fieldLabel(form,key)}<textarea rows={key==="message"?7:2} value={value} onChange={e=>setEditedForms(old=>({...old,[form.id]:{...values,[key]:e.target.value}}))}/><button className="tg-small-action" type="button" onClick={()=>copyValue(value)}>Copy {fieldLabel(form,key)}</button></label>)}
          <div className="tg-actions">
            <button className="tg-small-action" type="button" disabled={!!busy} onClick={()=>updateContactForm(form,"needs_review")}>Save edits</button>
            <button className="tg-small-action" type="button" disabled={!!busy} onClick={()=>deleteContactDraft(form)}>{busy==="delete:"+form.id?"Deleting…":"Delete draft"}</button>
            {directEligible
              ? <button className="tg-small-action" type="button" disabled={!!busy||form.status==="submitted_by_user"} onClick={()=>requestTelegramApproval(form)}>{busy==="telegram:"+form.id?"Sending to Telegram…":"Send to Telegram for approval"}</button>
              : <button className="tg-small-action" type="button" disabled>Automatic submission not yet supported</button>}
          </div>
          <p className="tg-note">{directEligible?"Review the exact draft in your private Telegram chat. Approve & Submit authorizes the bot to fill and submit only this version and official form. If CAPTCHA appears, complete it in Live View and send /resume SUBMISSION_ID.":"This form is not currently compatible with automatic submission. It remains saved and editable; no manual submission will be requested."}</p>
        </article>;
      })}
      {!visibleContactForms.length&&<p className="tg-empty">Your contact-form drafts will appear here after you prepare one from a saved company.</p>}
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
    <style jsx>{".pb-split{display:grid;grid-template-columns:minmax(0,.85fr) minmax(0,1.15fr);gap:12px;align-items:start}.pb-company{display:flex;flex-direction:column;gap:5px;width:100%;text-align:left;padding:10px;margin:0 0 8px;border:1px solid var(--tg-theme-hint-color,#777);border-radius:10px;background:transparent;color:inherit}.pb-company.active{border-color:var(--tg-theme-button-color,#2481cc);background:var(--tg-theme-secondary-bg-color,rgba(100,100,100,.12))}.pb-company small{opacity:.75}.pb-selected{min-width:0}.pb-split h3{font-size:1rem;margin:0 0 10px}@media(max-width:560px){.pb-split{grid-template-columns:minmax(0,1fr)}.pb-company-list{max-height:220px;overflow:auto}.pb-selected{border-top:1px solid var(--tg-theme-hint-color,#777);padding-top:12px}}"} </style>
    <footer className="tg-footer">Project Bezos · Verified company leads · Editable drafts · Explicit user-approved submissions only.</footer>
  </main>;
}
