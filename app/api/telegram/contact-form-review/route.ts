import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { requireWorkspaceAccess } from "../../../../lib/server/workspace-auth";
import { fetchPublicHtml, inspectContactPage, mapContactFields, normalizeWebsite } from "../../../../lib/server/project-bezos";
export const runtime="nodejs";

export async function GET(request:Request){
 const access=await requireWorkspaceAccess(request);if(!access.ok)return NextResponse.json({error:access.error},{status:access.status});
 const {data,error}=await access.context.supabase.from("contact_form_tasks").select("id,company_research_id,form_url,purpose,proposed_values,field_hints,form_fields,approved_values,status,approved_at,reviewed_at,created_at").eq("workspace_id",access.context.workspaceId).order("created_at",{ascending:false}).limit(100);
 if(error)return NextResponse.json({error:"Could not load form review queue."},{status:500});
 return NextResponse.json({tasks:data??[]},{headers:{"Cache-Control":"no-store"}});
}

export async function POST(request:Request){
 const access=await requireWorkspaceAccess(request,["owner","admin","member"]);if(!access.ok)return NextResponse.json({error:access.error},{status:access.status});
 const {supabase,user,workspaceId}=access.context;
 try{
  const body=await request.json();
  if(body?.action==="preview"){
   const companyId=String(body.companyId??""),profileId=String(body.profileId??"");
   if(!/^[0-9a-f-]{36}$/i.test(companyId)||!/^[0-9a-f-]{36}$/i.test(profileId))return NextResponse.json({error:"Choose a valid business and contact profile."},{status:400});
   const [{data:company},{data:profile}]=await Promise.all([
    supabase.from("company_research").select("id,company_name,website,contact_page_url").eq("id",companyId).eq("workspace_id",workspaceId).maybeSingle(),
    supabase.from("contact_profiles").select("id,sender_email,postal_address,personnel_name,inquiry_message").eq("id",profileId).eq("workspace_id",workspaceId).maybeSingle()
   ]);
   if(!company||!profile)return NextResponse.json({error:"Business or contact profile not found."},{status:404});
   const target=normalizeWebsite(company.contact_page_url||company.website||"");
   if(!target)return NextResponse.json({error:"No safe HTTPS contact page is available for this business."},{status:400});
   const inspection=await inspectContactPage(target);
   if(!inspection.contactPageUrl)return NextResponse.json({error:"No accessible public contact form was detected. Open the official website manually."},{status:422});
   const formTarget=inspection.contactPageUrl;
   const response=await fetchPublicHtml(formTarget);
   if(!response||response.status<200||response.status>=300||!response.contentType.toLowerCase().includes("text/html"))return NextResponse.json({error:"The contact page could not be inspected safely. Open the official page manually."},{status:422});
   const fields=mapContactFields(response.html,profile);
   const key=createHash("sha256").update(workspaceId+"|"+companyId+"|"+formTarget+"|"+profileId).digest("hex");
   const {data:existing}=await supabase.from("contact_form_tasks").select("id").eq("workspace_id",workspaceId).eq("idempotency_key",key).maybeSingle();
   if(existing)return NextResponse.json({error:"A preview already exists for this business and profile. Open the existing review task."},{status:409});
   const values={sender_email:profile.sender_email,postal_address:profile.postal_address,personnel_name:profile.personnel_name,inquiry_message:profile.inquiry_message};
   const {data:task,error}=await supabase.from("contact_form_tasks").insert({
    workspace_id:workspaceId,company_research_id:companyId,contact_profile_id:profileId,form_url:formTarget,purpose:"Website contact form preview",
    proposed_values:values,approved_values:values,field_hints:fields,form_fields:fields,status:"needs_review",idempotency_key:key,created_by:user.id
   }).select("id,company_research_id,form_url,proposed_values,form_fields,status,created_at").single();
   if(error||!task)throw error??new Error("Could not save form preview.");
   return NextResponse.json({task,reviewRequired:true,submissionEnabled:false},{status:201});
  }
  if(body?.action==="approve"){
   const taskId=String(body.taskId??"");
   if(!/^[0-9a-f-]{36}$/i.test(taskId))return NextResponse.json({error:"Invalid review task."},{status:400});
   const {data:task}=await supabase.from("contact_form_tasks").select("id,status,form_url,proposed_values,form_fields").eq("id",taskId).eq("workspace_id",workspaceId).maybeSingle();
   if(!task)return NextResponse.json({error:"Review task not found."},{status:404});
   if(task.status!=="needs_review")return NextResponse.json({error:"This task is no longer awaiting approval."},{status:409});
   const fields=Array.isArray(task.form_fields)?task.form_fields:[];
   const submittedValues=body.values;
   if(!submittedValues||typeof submittedValues!=="object"||Array.isArray(submittedValues))return NextResponse.json({error:"Reviewed field values are required."},{status:400});
   const allowedKeys=new Set(fields.slice(0,40).map((field:any,index:number)=>String(field?.name||field?.id||"field_"+index)));
   const approvedValues:Record<string,string>={};
   for(const [key,value] of Object.entries(submittedValues)){
    if(!allowedKeys.has(key)||typeof value!=="string"||value.length>10000)return NextResponse.json({error:"One or more reviewed field values are invalid."},{status:400});
    approvedValues[key]=value;
   }
   const {data,error}=await supabase.from("contact_form_tasks").update({
    status:"approved_for_manual_entry",approved_by:user.id,approved_at:new Date().toISOString(),
    reviewed_by:user.id,reviewed_at:new Date().toISOString(),approved_values:approvedValues,
    updated_at:new Date().toISOString()
   }).eq("id",taskId).eq("workspace_id",workspaceId).eq("status","needs_review")
    .select("id,status,form_url,approved_values,approved_at").maybeSingle();
   if(error||!data)return NextResponse.json({error:"Approval could not be recorded. Refresh the queue."},{status:409});
   await supabase.from("audit_logs").insert({workspace_id:workspaceId,actor_id:user.id,event_type:"contact_form.approved_for_manual_entry",entity_type:"contact_form_task",entity_id:taskId,metadata:{form_url:task.form_url}});
   return NextResponse.json({task:data,submissionEnabled:false,message:"Approved for manual entry only. No form was submitted."});
  }
  return NextResponse.json({error:"Action must be preview or approve."},{status:400});
 }catch(error){console.error("contact form review failed",error);return NextResponse.json({error:"Could not prepare or approve this contact form."},{status:500});}
}
