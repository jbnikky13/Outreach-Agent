"use client";
import { useEffect, useState } from "react";

type Batch={id:string;region:string;country_name:string;industry:string;status:string;sample_limit:number};
type Profile={id:string;name:string;sender_email:string;is_default:boolean};
type Company={id:string;company_name:string;website:string|null;headquarters:string|null;contact_page_url:string|null;geo_target_batch_id:string|null};
type Task={id:string;form_url:string;status:string;form_fields:any[];approved_values:any;proposed_values:any};

export default function ProjectBezosDiscoveryPage(){
 const [batches,setBatches]=useState<Batch[]>([]),[profiles,setProfiles]=useState<Profile[]>([]);
 const [companies,setCompanies]=useState<Company[]>([]),[tasks,setTasks]=useState<Task[]>([]);
 const [profileId,setProfileId]=useState(""),[busy,setBusy]=useState(""),[error,setError]=useState(""),[notice,setNotice]=useState("");\n const [editedValues,setEditedValues]=useState<Record<string,Record<string,string>>>({});
 async function load(){
  const responses=await Promise.all([
   fetch("/api/telegram/geo-batches",{cache:"no-store"}),fetch("/api/telegram/contact-profiles",{cache:"no-store"}),
   fetch("/api/telegram/companies",{cache:"no-store"}),fetch("/api/telegram/contact-form-review",{cache:"no-store"})
  ]);
  const data=await Promise.all(responses.map(r=>r.json()));
  const bad=responses.findIndex(r=>!r.ok);if(bad>=0)throw new Error(data[bad].error||"Could not load discovery workspace.");
  setBatches(data[0].batches||[]);setProfiles(data[1].profiles||[]);setCompanies(data[2].companies||[]);setTasks(data[3].tasks||[]);
  if(!profileId&&data[1].profiles?.length)setProfileId(data[1].profiles.find((p:Profile)=>p.is_default)?.id||data[1].profiles[0].id);
 }
 useEffect(()=>{load().catch(e=>setError(e.message||"Load failed"));},[]);
 async function discover(batch:Batch){
  setBusy(batch.id);setError("");setNotice("");
  try{const r=await fetch("/api/telegram/geo-batches/"+batch.id+"/discover",{method:"POST"});const d=await r.json();if(!r.ok)throw new Error(d.error||"Discovery failed");await load();setNotice("Found and saved "+d.count+" businesses for "+batch.region+".");}
  catch(e){setError(e instanceof Error?e.message:"Discovery failed");}finally{setBusy("");}
 }
 async function preview(company:Company){
  if(!profileId){setError("Create a sender profile first.");return;}
  setBusy(company.id);setError("");setNotice("");
  try{const r=await fetch("/api/telegram/contact-form-review",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"preview",companyId:company.id,profileId})});const d=await r.json();if(!r.ok)throw new Error(d.error||"Preview failed");await load();setNotice("Preview created. Check every suggested value before approval.");}
  catch(e){setError(e instanceof Error?e.message:"Preview failed");}finally{setBusy("");}
 }
 async function approve(task:Task){
  if(!window.confirm("Approve this form for manual entry? The app will not submit it."))return;
  setBusy(task.id);setError("");setNotice("");
  try{const r=await fetch("/api/telegram/contact-form-review",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"approve",taskId:task.id,values:editedValues[task.id]||task.approved_values||task.proposed_values||{}})});const d=await r.json();if(!r.ok)throw new Error(d.error||"Approval failed");await load();setNotice("Approved for manual entry only. No website form was submitted.");}
  catch(e){setError(e instanceof Error?e.message:"Approval failed");}finally{setBusy("");}
 }
 return <main className="tg-shell">
  <header className="tg-header"><div className="tg-brand"><div className="tg-mark">PB</div><div><b>PROJECT BEZOS</b><span>Discovery and review</span></div></div><a href="/mini-app/project-bezos">Back to profiles and targeting</a></header>
  <section className="tg-welcome"><p className="tg-eyebrow">BUSINESS RESEARCH</p><h1>Discover. Review. Prepare.</h1><p>Run bounded regional searches, inspect public contact pages and prepare review-only form previews.</p></section>
  {(error||notice)&&<section className={error?"tg-message tg-message-error":"tg-message"} role={error?"alert":"status"}>{error||notice}</section>}
  <section className="tg-panel"><h2>Geographic batches</h2><p className="tg-note">Each search is limited to the batch sample size. Configure a search provider key in the deployment before discovery can run.</p>
   {batches.map(b=><div className="tg-list-row" key={b.id}><div><b>{b.industry} · {b.region}, {b.country_name}</b><span>Limit {b.sample_limit} · {b.status}</span></div><button className="tg-small-action" disabled={!!busy||b.status==="researching"} onClick={()=>discover(b)}>{busy===b.id?"Searching…":"Discover businesses"}</button></div>)}
   {!batches.length&&<p className="tg-empty">Create a geographic batch on the previous screen first.</p>}
  </section>
  <section className="tg-panel"><h2>Business results</h2><label>Sender profile<select value={profileId} onChange={e=>setProfileId(e.target.value)}><option value="">Choose profile</option>{profiles.map(p=><option key={p.id} value={p.id}>{p.name} · {p.sender_email}</option>)}</select></label>
   {companies.map(c=><div className="tg-list-row" key={c.id}><div><b>{c.company_name}</b><span>{c.headquarters||"Location not confirmed"} · {c.contact_page_url?"Contact form page detected":"No form detected"} · {c.website}</span></div><div className="tg-actions">{c.website&&<a href={c.website} target="_blank" rel="noreferrer">Website</a>}{c.contact_page_url&&<button className="tg-small-action" disabled={!!busy} onClick={()=>preview(c)}>{busy===c.id?"Preparing…":"Prepare form preview"}</button>}</div></div>)}
   {!companies.length&&<p className="tg-empty">No results yet.</p>}
  </section>
  <section className="tg-panel"><h2>Form review queue</h2><p className="tg-note">Suggested mappings are not guaranteed. Check every field on the destination website. Approval is for manual entry only.</p>
   {tasks.map(t=><div className="tg-list-row" key={t.id}><div><b>{t.form_url}</b><span>{t.status}</span>{(t.form_fields||[]).map((field:any,i:number)=>{const key=field.name||field.id||String(i);const values=editedValues[t.id]||t.approved_values||t.proposed_values||{};const value=values[key]??field.suggestedValue??"";return <div key={i} className="tg-review-field"><label>{field.label||field.name||field.id||"Form field"}{field.required?" · required":""}<textarea rows={2} value={value} disabled={t.status!=="needs_review"} onChange={e=>setEditedValues(previous=>({...previous,[t.id]:{...(previous[t.id]||t.approved_values||t.proposed_values||{}),[key]:e.target.value}}))}/></label><span>{field.confidence} confidence · {field.name||field.id||"unlabelled field"}</span><button type="button" className="tg-small-action" onClick={()=>copyValue(value)}>Copy value</button></div>})}</div><div className="tg-actions"><a href={t.form_url} target="_blank" rel="noreferrer">Open form</a><button className="tg-small-action" onClick={()=>copyValue(Object.entries(editedValues[t.id]||t.approved_values||t.proposed_values||{}).map(([k,v])=>k+": "+v).join("\\n"))}>Copy all values</button>{t.status==="needs_review"&&<button className="tg-small-action" disabled={!!busy} onClick={()=>approve(t)}>{busy===t.id?"Approving…":"Approve reviewed values"}</button>}</div></div>)}
   {!tasks.length&&<p className="tg-empty">No form previews yet.</p>}
  </section>
 </main>;
}
