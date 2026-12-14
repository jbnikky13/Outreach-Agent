import { NextResponse } from "next/server";
import { requireWorkspaceAccess } from "../../../../../../lib/server/workspace-auth";

export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: Context) {
  const access = await requireWorkspaceAccess(request, ["owner", "admin", "member"]);
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });
  const { id } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Invalid application ID." }, { status: 400 });
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return NextResponse.json({ error: "Draft regeneration is not configured." }, { status: 503 });
  try {
    const body = await request.json();
    const target = body?.target === "coverLetter" ? "coverLetter" : "answer";
    const index = Number(body?.index);
    const { data: application } = await access.context.supabase.from("job_applications")
      .select("id,status,current_version,candidate_profile_id,opportunity_id")
      .eq("id", id).eq("workspace_id", access.context.workspaceId).maybeSingle();
    if (!application || ["submitted", "submission_failed"].includes(application.status))
      return NextResponse.json({ error: "This application cannot be regenerated." }, { status: 409 });
    const [{ data: version }, { data: candidate }, { data: job }] = await Promise.all([
      access.context.supabase.from("application_versions").select("content,version_no")
        .eq("application_id", id).eq("workspace_id", access.context.workspaceId)
        .eq("version_no", application.current_version).maybeSingle(),
      access.context.supabase.from("candidate_profiles").select("*")
        .eq("id", application.candidate_profile_id).eq("workspace_id", access.context.workspaceId).maybeSingle(),
      access.context.supabase.from("job_opportunities").select("title,company_name,description")
        .eq("id", application.opportunity_id).eq("workspace_id", access.context.workspaceId).maybeSingle()
    ]);
    if (!version || !candidate || !job) return NextResponse.json({ error: "Application context is incomplete." }, { status: 409 });
    const answers = Array.isArray(version.content?.formAnswers) ? version.content.formAnswers : [];
    if (target === "answer" && (!Number.isInteger(index) || index < 0 || index >= answers.length))
      return NextResponse.json({ error: "Select a valid application question." }, { status: 400 });
    const subject = target === "coverLetter" ? "cover letter" : "answer to this application question: " + answers[index].question;
    const prompt = [
      "Rewrite only the requested job-application section for human review.",
      "Use only facts in the candidate profile. Do not invent qualifications, employers, dates, metrics, permissions, work eligibility or experience.",
      "If the profile does not support an answer, return an empty string.",
      "Return only the rewritten text, no JSON or commentary.",
      "Requested section: " + subject,
      "Existing text: " + (target === "coverLetter" ? version.content.coverLetter : answers[index].answer),
      "Candidate facts: " + JSON.stringify({full_name:candidate.full_name,professional_title:candidate.professional_title,professional_summary:candidate.professional_summary,skills:candidate.skills,work_history:candidate.work_history,education:candidate.education,certifications:candidate.certifications,location:candidate.location}),
      "Role: " + job.title + " at " + job.company_name,
      "Job description: " + String(job.description || "").slice(0,12000)
    ].join("\n\n");
    const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=" + encodeURIComponent(apiKey), {
      method:"POST", headers:{"Content-Type":"application/json"},
      body:JSON.stringify({contents:[{parts:[{text:prompt}]}],generationConfig:{temperature:0.15}}),
      signal:AbortSignal.timeout(25000)
    });
    const provider = await response.json();
    if (!response.ok) return NextResponse.json({error:"The drafting provider is temporarily unavailable."},{status:503});
    const text = provider?.candidates?.[0]?.content?.parts?.map((part:any)=>part.text||"").join("\n").trim();
    if (typeof text !== "string" || !text) return NextResponse.json({error:"No supported replacement text was generated. Your existing text was not changed."},{status:502});
    return NextResponse.json({text:text.slice(0,target==="coverLetter"?12000:5000),target,index});
  } catch {
    return NextResponse.json({error:"Could not regenerate this application section."},{status:500});
  }
}
