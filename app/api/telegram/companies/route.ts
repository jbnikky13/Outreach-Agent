import { NextResponse } from "next/server";
import { requireWorkspaceAccess } from "../../../../../lib/server/workspace-auth";
export const runtime="nodejs";
export async function GET(request:Request){
 const access=await requireWorkspaceAccess(request); if(!access.ok)return NextResponse.json({error:access.error},{status:access.status});
 const url=new URL(request.url), batchId=url.searchParams.get("batchId");
 let query=access.context.supabase.from("company_research").select("id,company_name,website,industry,headquarters,description,contact_email,contact_page_url,contact_channels,research_status,geo_target_batch_id,source_urls,created_at").eq("workspace_id",access.context.workspaceId).order("created_at",{ascending:false}).limit(200);
 if(batchId){if(!/^[0-9a-f-]{36}$/i.test(batchId))return NextResponse.json({error:"Invalid batch ID."},{status:400});query=query.eq("geo_target_batch_id",batchId);}
 const {data,error}=await query;if(error){console.error(error);return NextResponse.json({error:"Could not load discovered businesses."},{status:500});}
 return NextResponse.json({companies:data??[]},{headers:{"Cache-Control":"no-store"}});
}
