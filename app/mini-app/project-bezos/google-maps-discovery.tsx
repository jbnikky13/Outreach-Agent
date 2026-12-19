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

export default function GoogleMapsDiscoveryPanel({ sector, onSearchStart, onVerified }: {
  sector: string;
  onSearchStart: () => void;
  onVerified: (companyId: string, companyName: string) => void;
}) {
  const [query, setQuery] = useState("manufacturing companies");
  const [location, setLocation] = useState("");
  const [places, setPlaces] = useState<Place[]>([]);
  const [busy, setBusy] = useState(false);
  const [preparing, setPreparing] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");

  async function search() {
    setBusy(true);
    setError("");
    setNote("");
    setPlaces([]);
    onSearchStart();
    try {
      const response = await fetch("/api/telegram/google-maps-search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query, location })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Google Maps search failed.");
      setPlaces(data.places || []);
      setNote(data.note || "Results are discovery candidates; verify official details before saving.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Google Maps search failed.");
    } finally {
      setBusy(false);
    }
  }

  async function prepareDraft(place: Place) {
    setPreparing(place.id || place.mapsUrl);
    setError("");
    try {
      const response = await fetch("/api/telegram/marine-opportunities", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "verify_google_place", name: place.name, website: place.website, address: place.address, category: place.category, sector })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "No contact-form draft could be prepared for this place.");
      onVerified(data.result.id, data.result.companyName || place.name);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No contact-form draft could be prepared for this place.");
    } finally {
      setPreparing("");
    }
  }

  return <section className="tg-panel">
    <div className="tg-panel-head"><h2>Google Maps company discovery</h2><span className="tg-note">Start here</span></div>
    <p className="tg-note">Search Google Maps, then prepare a contact-form draft for each place. The bot goes straight to the company's contact form. Nothing is submitted until you approve it.</p>
    <div className="tg-form">
      <label>Company type or name<input value={query} onChange={event => setQuery(event.target.value)} placeholder="e.g. marine logistics companies" /></label>
      <label>Target location<input value={location} onChange={event => setLocation(event.target.value)} placeholder="e.g. Dubai, UAE" /></label>
      <button className="tg-primary" type="button" disabled={busy || !query.trim() || !location.trim()} onClick={search}>{busy ? "Searching Google Maps…" : "Search Google Maps"}</button>
    </div>
    {error && <div className="tg-message tg-message-error" role="alert">{error}</div>}
    {note && <p className="tg-note">{note}</p>}
    {!!places.length && <div className="tg-form">
      {places.map(place => <article className="tg-result" key={place.id || place.mapsUrl}>
        <b>{place.name}</b>
        <p className="tg-note">{place.category} · {place.businessStatus.replace(/_/g, " ").toLowerCase()}</p>
        <p>{place.address}</p>
        <div className="tg-actions">
          <a className="tg-small-action" href={place.mapsUrl} target="_blank" rel="noreferrer">View on Google Maps</a>
          {place.website && <a className="tg-small-action" href={place.website} target="_blank" rel="noreferrer">Open website</a>}
          {place.website
            ? <button className="tg-small-action" type="button" disabled={!!preparing} onClick={() => prepareDraft(place)}>{preparing === (place.id || place.mapsUrl) ? "Preparing draft…" : "Prepare contact-form draft"}</button>
            : <p className="tg-note">No website listed on Google, so no contact form can be found for this place.</p>}
        </div>
      </article>)}
    </div>}
    {places.length === 0 && !busy && !error && note && <p className="tg-empty">No matching Google Maps places were returned.</p>}
  </section>;
}
