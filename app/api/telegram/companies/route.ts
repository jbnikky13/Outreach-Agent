import { NextResponse } from "next/server";
import { requireWorkspaceAccess } from "../../../../lib/server/workspace-auth";
import { inspectContactPage, normalizeWebsite } from "../../../../lib/server/project-bezos";
export const runtime="nodejs";
export async function GET(request:Request){
 const access=await requireWorkspaceAccess(request); if(!access.ok)return NextResponse.json({error:access.error},{status:access.status});
 const url=new URL(request.url), batchId=url.searchParams.get("batchId");
 let query=access.context.supabase.from("company_research").select("id,company_name,website,industry,headquarters,description,contact_email,contact_page_url,contact_channels,research_status,geo_target_batch_id,source_urls,created_at").eq("workspace_id",access.context.workspaceId).order("created_at",{ascending:false}).limit(200);
 if(batchId){if(!/^[0-9a-f-]{36}$/i.test(batchId))return NextResponse.json({error:"Invalid batch ID."},{status:400});query=query.eq("geo_target_batch_id",batchId);}
 const {data,error}=await query;if(error){console.error(error);return NextResponse.json({error:"Could not load discovered businesses."},{status:500});}
 return NextResponse.json({companies:data??[]},{headers:{"Cache-Control":"no-store"}});
}


export async function POST(request:Request){
 const access=await requireWorkspaceAccess(request,["owner","admin","member"]);
 if(!access.ok)return NextResponse.json({error:access.error},{status:access.status});
 try{
  const body=await request.json();
  const companyName=typeof body?.companyName==="string"?body.companyName.trim().slice(0,200):"";
  const rawWebsite=typeof body?.website==="string"?body.website.trim():"";
  const website=normalizeWebsite(rawWebsite);
  const industry=typeof body?.industry==="string"?body.industry.trim().slice(0,160):"";
  const headquarters=typeof body?.headquarters==="string"?body.headquarters.trim().slice(0,240):"";
  const description=typeof body?.description==="string"?body.description.trim().slice(0,1000):"";
  const batchId=typeof body?.batchId==="string"&&body.batchId.trim()?body.batchId.trim():null;
  if(companyName.length<2||!website)return NextResponse.json({error:"Provide a company name and a valid public HTTPS website."},{status:400});
  const {supabase,user,workspaceId}=access.context;
  if(batchId){
   if(!/^[0-9a-f-]{36}$/i.test(batchId))return NextResponse.json({error:"Invalid batch ID."},{status:400});
   const {data:batch}=await supabase.from("geo_target_batches").select("id").eq("id",batchId).eq("workspace_id",workspaceId).maybeSingle();
   if(!batch)return NextResponse.json({error:"Geographic batch not found in this workspace."},{status:404});
  }
  const domain=new URL(website).hostname.replace(/^www\\./,"");
  const form=await inspectContactPage(website);
  const values={
   workspace_id:workspaceId,company_name:companyName,website,normalized_domain:domain,
   industry:industry||null,headquarters:headquarters||null,description:description||"Manually added business lead.",
   research_query:"manual entry",source_urls:[website],contact_page_url:form.contactPageUrl,
   contact_channels:{website:true,contact_form:!!form.contactPageUrl},research_status:"needs_review",
   geo_target_batch_id:batchId,last_discovered_at:new Date().toISOString(),updated_at:new Date().toISOString()
  };
  const {data:existing}=await supabase.from("company_research").select("id").eq("workspace_id",workspaceId).eq("normalized_domain",domain).maybeSingle();
  let company;
  if(existing?.id){
   const {data,error}=await supabase.from("company_research").update(values).eq("id",existing.id).eq("workspace_id",workspaceId).select("id,company_name,website,contact_page_url,research_status").single();
   if(error||!data)throw error??new Error("Could not update the existing business.");
   company=data;
  }else{
   const {data,error}=await supabase.from("company_research").insert({...values,created_by:user.id}).select("id,company_name,website,contact_page_url,research_status").single();
   if(error||!data)throw error??new Error("Could not save the business.");
   company=data;
  }
  await supabase.from("audit_logs").insert({workspace_id:workspaceId,actor_id:user.id,event_type:"company_research.manually_added",entity_type:"company_research",entity_id:company.id,metadata:{domain,contact_page_found:!!form.contactPageUrl}});
  return NextResponse.json({company,manualEntry:true,contactPageFound:!!form.contactPageUrl},{status:existing?.id?200:201});
 }catch(error){
  console.error("manual company entry failed",error);
  return NextResponse.json({error:"Could not add this business. Check the details and try again."},{status:500});
 }
}
