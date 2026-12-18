"use client";

import { useState } from "react";

type Place = {
  id: string;
  name: string;
  address: string;
  website: string | null;
  mapsUrl: string;
  latitude: number | null;
  longitude: number | null;
  businessStatus: string;
  category: string;
};

export default function GoogleMapsDiscoveryPanel({ onUseCandidate }: { onUseCandidate: (place: Place) => void }) {
  const [query, setQuery] = useState("marine service companies");
  const [location, setLocation] = useState("UAE, Saudi Arabia, Qatar, Singapore and the Netherlands");
  const [places, setPlaces] = useState<Place[]>([]);
  const [nextPageToken, setNextPageToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");

  async function search(pageToken?: string) {
    setBusy(true);
    setError("");
    setNote("");
    if (!pageToken) { setPlaces([]); setNextPageToken(""); }
    try {
      const response = await fetch("/api/telegram/google-maps-search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query, location, ...(pageToken ? { pageToken } : {}) })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Google Maps search failed.");
      setPlaces(old => {
        const incoming: Place[] = Array.isArray(data.places) ? data.places as Place[] : [];
        const combined: Place[] = pageToken ? [...old, ...incoming] : incoming;
        const seen = new Set<string>();
        return combined.filter(place => {
          const key = place.id || place.mapsUrl;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        }).slice(0, 30);
      });
      setNextPageToken(data.nextPageToken || "");
      setNote(data.note || "Results are discovery candidates; verify official details before saving.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Google Maps search failed.");
    } finally {
      setBusy(false);
    }
  }

  return <section className="tg-panel">
    <div className="tg-panel-head"><h2>Google Maps company discovery</h2><span className="tg-note">Places search · server-side key</span></div>
    <p className="tg-note">Find marine operators, ship chandlers, vessel managers and suppliers worldwide using Google Places. Results are candidates only; Project Bezos still requires official-website verification before a company is treated as a verified lead.</p>
    <div className="tg-form">
      <label>Company type or name<input value={query} onChange={event => { setQuery(event.target.value); setNextPageToken(""); }} placeholder="e.g. marine logistics companies" /></label>
      <label>Target location<input value={location} onChange={event => { setLocation(event.target.value); setNextPageToken(""); }} placeholder="e.g. Port Harcourt, Nigeria" /></label>
      <button className="tg-primary" type="button" disabled={busy || !query.trim() || !location.trim()} onClick={() => search()}>{busy ? "Searching Google Maps…" : "Search Google Maps"}</button>
    </div>
    {error && <div className="tg-message tg-message-error" role="alert">{error}</div>}
    {note && <p className="tg-note">{note}</p>}
    {!!places.length && <div className="tg-form">
      {places.map(place => <article className="tg-result" key={place.id || place.mapsUrl}>
        <b>{place.name}</b>
        <p className="tg-note">{place.category} · {place.businessStatus.replace(/_/g, " ")}</p>
        <p>{place.address}</p>
        <div className="tg-actions">
          <a className="tg-small-action" href={place.mapsUrl} target="_blank" rel="noreferrer">View on Google Maps</a>
          {place.website && <a className="tg-small-action" href={place.website} target="_blank" rel="noreferrer">Official website candidate</a>}
          <button className="tg-small-action" type="button" onClick={() => onUseCandidate(place)}>Verify and add company</button>
        </div>
      </article>)}
    </div>}
    {nextPageToken && places.length < 30 && <button className="tg-small-action" type="button" disabled={busy} onClick={() => search(nextPageToken)}>{busy ? "Loading more places…" : "Load more companies (" + places.length + "/30)"}</button>}
    {places.length > 0 && <p className="tg-note">{places.length} of up to 30 Google Places candidates loaded. Verify each company before adding it.</p>}
    {places.length === 0 && !busy && !error && note && <p className="tg-empty">No matching Google Maps places were returned.</p>}
  </section>;
}
