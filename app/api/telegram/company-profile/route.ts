import { NextResponse } from "next/server";
import { requireWorkspaceAccess } from "../../../../lib/server/workspace-auth";

export const runtime = "nodejs";

function clean(value: unknown, max = 4000): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized ? normalized.slice(0, max) : null;
}

function cleanMessage(value: unknown, max = 2000): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.replace(/\r\n?/g, "\n").trim();
  return normalized ? normalized.slice(0, max) : null;
}

function responseError(message: string, status: number) {
  return NextResponse.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET(request: Request) {
  const access = await requireWorkspaceAccess(request, ["owner", "admin", "member", "reviewer"]);
  if (!access.ok) return responseError(access.error, access.status);
  const { data, error } = await access.context.supabase
    .from("company_profiles")
    .select("company_name,website,industry,description,headquarters,contact_person,contact_email,contact_phone,products_services,operating_regions,manufacturing_categories,contact_country,contact_street_address,contact_city,contact_state,contact_zip_code,default_contact_message")
    .eq("workspace_id", access.context.workspaceId)
    .maybeSingle();

  if (error) {
    console.error("Project Bezos company profile read failed", error);
    return responseError("Could not load your saved company profile.", 500);
  }

  return NextResponse.json({ profile: data ?? null }, { headers: { "Cache-Control": "no-store" } });
}

export async function PUT(request: Request) {
  const access = await requireWorkspaceAccess(request, ["owner", "admin", "member"]);
  if (!access.ok) return responseError(access.error, access.status);

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return responseError("A company profile is required.", 400);
  }

  const categories = Array.isArray(body.manufacturing_categories)
    ? [...new Set(body.manufacturing_categories.filter((value: unknown): value is string => typeof value === "string").map((value: string) => value.trim().slice(0, 80)).filter(Boolean))].slice(0, 20)
    : [];

  const profile = {
    workspace_id: access.context.workspaceId,
    company_name: clean(body.company_name, 240),
    website: clean(body.website, 500),
    industry: clean(body.industry, 180),
    description: clean(body.description, 4000),
    headquarters: clean(body.headquarters, 240),
    contact_person: clean(body.contact_person, 180),
    contact_email: clean(body.contact_email, 320),
    contact_phone: clean(body.contact_phone, 80),
    products_services: clean(body.products_services, 4000),
    operating_regions: clean(body.operating_regions, 1000),
    manufacturing_categories: categories,
    contact_country: clean(body.contact_country, 100),
    contact_street_address: clean(body.contact_street_address, 500),
    contact_city: clean(body.contact_city, 160),
    contact_state: clean(body.contact_state, 160),
    contact_zip_code: clean(body.contact_zip_code, 40),
    default_contact_message: cleanMessage(body.default_contact_message),
    updated_at: new Date().toISOString()
  };

  if (!profile.company_name && !profile.contact_person && !profile.contact_email) {
    return responseError("Add at least a company name, contact person or business email before saving.", 400);
  }

  const { data, error } = await access.context.supabase
    .from("company_profiles")
    .upsert(profile, { onConflict: "workspace_id" })
    .select("company_name,website,industry,description,headquarters,contact_person,contact_email,contact_phone,products_services,operating_regions,manufacturing_categories,contact_country,contact_street_address,contact_city,contact_state,contact_zip_code,default_contact_message,updated_at")
    .single();

  if (error || !data) {
    console.error("Project Bezos company profile save failed", error);
    return responseError("Could not save your company profile. Please try again.", 500);
  }

  return NextResponse.json({ profile: data }, { headers: { "Cache-Control": "no-store" } });
}
