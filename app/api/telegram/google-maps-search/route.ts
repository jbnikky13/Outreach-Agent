import { NextResponse } from "next/server";
import { requireWorkspaceAccess } from "../../../../lib/server/workspace-auth";

export const runtime = "nodejs";
export const maxDuration = 20;

type Place = {
  id?: string;
  displayName?: { text?: string };
  formattedAddress?: string;
  location?: { latitude?: number; longitude?: number };
  websiteUri?: string;
  googleMapsUri?: string;
  businessStatus?: string;
  primaryTypeDisplayName?: { text?: string };
  types?: string[];
};

export async function POST(request: Request) {
  const access = await requireWorkspaceAccess(request, ["owner", "admin", "member"]);
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status });

  try {
    const body = await request.json();
    const query = typeof body?.query === "string" ? body.query.trim().slice(0, 180) : "";
    const location = typeof body?.location === "string" ? body.location.trim().slice(0, 120) : "";
    const pageToken = typeof body?.pageToken === "string" ? body.pageToken.trim().slice(0, 1000) : "";
    if (!query || !location) {
      return NextResponse.json({ error: "Enter a company type or name and a target location." }, { status: 400 });
    }

    const apiKey = process.env.GOOGLE_MAPS_API_KEY?.trim();
    if (!apiKey) {
      return NextResponse.json({ error: "Google Maps is not configured for this deployment. Add GOOGLE_MAPS_API_KEY to the Vercel environment used by this deployment and redeploy." }, { status: 503 });
    }

    const response = await fetch("https://places.googleapis.com/v1/places:searchText", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask": "places.id,places.displayName,places.formattedAddress,places.location,places.websiteUri,places.googleMapsUri,places.businessStatus,places.primaryTypeDisplayName,places.types,nextPageToken"
      },
      body: JSON.stringify({
        textQuery: query + " in " + location,
        pageSize: 10,
        languageCode: "en",
        ...(pageToken ? { pageToken } : {})
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(15000)
    });

    if (!response.ok) {
      const status = response.status;
      if (status === 401 || status === 403) {
        return NextResponse.json({ error: "Google Places rejected the key. Check that Places API (New) is enabled and the key permits this server-side API." }, { status: 502 });
      }
      if (status === 429) {
        return NextResponse.json({ error: "Google Places quota or rate limit reached. Try again later." }, { status: 429 });
      }
      return NextResponse.json({ error: "Google Places search failed with HTTP " + status + "." }, { status: 502 });
    }

    const payload = await response.json() as { places?: Place[]; nextPageToken?: string };
    const places = (payload.places || []).flatMap(place => {
      const name = place.displayName?.text?.trim();
      const address = place.formattedAddress?.trim();
      const mapsUrl = place.googleMapsUri;
      if (!name || !address || !mapsUrl || !/^https:\/\//i.test(mapsUrl)) return [];
      const website = place.websiteUri && /^https:\/\//i.test(place.websiteUri) ? place.websiteUri : null;
      return [{
        id: place.id || "",
        name,
        address,
        website,
        mapsUrl,
        latitude: place.location?.latitude ?? null,
        longitude: place.location?.longitude ?? null,
        businessStatus: place.businessStatus || "UNKNOWN",
        category: place.primaryTypeDisplayName?.text || place.types?.[0] || "Business"
      }];
    });

    await access.context.supabase.from("audit_logs").insert({
      workspace_id: access.context.workspaceId,
      actor_id: access.context.user.id,
      event_type: "project_bezos.google_places_search",
      entity_type: "company_research",
      entity_id: null,
      metadata: { query, location, result_count: places.length, source: "Google Places API (New)" }
    });

    return NextResponse.json({
      places,
      count: places.length,
      nextPageToken: payload.nextPageToken || null,
      note: "Google Maps results are discovery candidates, not verified company leads. Confirm the official website and registry evidence before saving a company."
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({
      error: error instanceof Error ? error.message.slice(0, 240) : "Google Maps search failed."
    }, { status: 500 });
  }
}
