import { NextResponse } from "next/server";
import { requireWorkspaceAccess } from "../../../../../../lib/server/workspace-auth";
import { inspectContactPage, normalizeWebsite } from "../../../../../../lib/server/project-bezos";
import { searchBusinessesWithFallback } from "../../../../../../lib/server/business-search";

export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const access = await requireWorkspaceAccess(request, ["owner","admin","member"]);
  if (!access.ok) return NextResponse.json({error:access.error},{status:access.status});
  const {id}=await context.params;
  if(!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({error:"Invalid batch ID."},{status:400});
  const {supabase,user,workspaceId}=access.context;
  const {data:batch}=await supabase.from("geo_target_batches").select("*").eq("id",id).eq("workspace_id",workspaceId).maybeSingle();
  if(!batch) return NextResponse.json({error:"Geographic batch not found."},{status:404});
  if(batch.status==="researching") return NextResponse.json({error:"This batch is already being processed."},{status:409});
  await supabase.from("geo_target_batches").update({status:"researching",updated_at:new Date().toISOString()}).eq("id",id).eq("workspace_id",workspaceId);
  try {
    const query=[batch.industry,batch.city,batch.region,batch.country_name,"companies official website"].filter(Boolean).join(" ");
    const search=await searchBusinessesWithFallback(query,batch.sample_limit,batch.country_code);
    const results=search.results;
    const saved=[];
    for(const result of results) {
      const website=normalizeWebsite(result.website);
      if(!website) continue;
      const domain=new URL(website).hostname.replace(/^www\./,"");
      const {data:existing}=await supabase.from("company_research").select("id")
        .eq("workspace_id",workspaceId).eq("normalized_domain",domain).maybeSingle();
      const form=await inspectContactPage(website);
      const values={
        workspace_id:workspaceId,company_name:result.name,website,normalized_domain:domain,
        industry:batch.industry,headquarters:[batch.city,batch.region,batch.country_name].filter(Boolean).join(", "),
        description:result.snippet,research_query:query,source_urls:[result.sourceUrl],
        contact_page_url:form.contactPageUrl,contact_channels:{website:true,contact_form:!!form.contactPageUrl},
        research_status:"needs_review",geo_target_batch_id:id,last_discovered_at:new Date().toISOString(),updated_at:new Date().toISOString()
      };
      let companyId:string;
      if(existing?.id) {
        const {data,error}=await supabase.from("company_research").update(values).eq("id",existing.id).eq("workspace_id",workspaceId).select("id").single();
        if(error||!data) throw error ?? new Error("Company update failed.");
        companyId=data.id;
      } else {
        const {data,error}=await supabase.from("company_research").insert({...values,created_by:user.id}).select("id").single();
        if(error||!data) throw error ?? new Error("Company insert failed.");
        companyId=data.id;
      }
      saved.push({id:companyId,name:result.name,website,contactPageUrl:form.contactPageUrl,hasContactForm:!!form.contactPageUrl});
    }
    await supabase.from("geo_target_batches").update({status:"completed",updated_at:new Date().toISOString()}).eq("id",id).eq("workspace_id",workspaceId);
    await supabase.from("audit_logs").insert({workspace_id:workspaceId,actor_id:user.id,event_type:"geo_target_batch.discovered",entity_type:"geo_target_batch",entity_id:id,metadata:{query,result_count:saved.length,search_provider:search.provider,attempted_providers:search.attemptedProviders}});
    return NextResponse.json({batchId:id,query,results:saved,count:saved.length,limit:batch.sample_limit,searchProvider:search.provider,attemptedProviders:search.attemptedProviders});
  } catch(error) {
    await supabase.from("geo_target_batches").update({status:"paused",updated_at:new Date().toISOString()}).eq("id",id).eq("workspace_id",workspaceId);
    const message=error instanceof Error?error.message:"Business discovery failed.";
    return NextResponse.json({error:message},{status:502});
  }
}
