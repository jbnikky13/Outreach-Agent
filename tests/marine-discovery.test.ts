import test from "node:test";
import assert from "node:assert/strict";
import {
  buildManufacturingSearchQuery, buildMarineSearchQuery, cleanMarineText, filterIndividualCompanyResults, inferMarineContractType,
  marineContractStatuses, marineDomainOf, marinePublicHttpsUrl
} from "../lib/server/marine-discovery";

test("marine search query targets procurement and subcontracting, not employment vacancies", () => {
  const companies = buildMarineSearchQuery({ mode: "companies", service: "tugboat charter", location: "Bonny, Nigeria", keywords: "Onne port" });
  const contracts = buildMarineSearchQuery({ mode: "contracts", service: "offshore support vessels", location: "Nigeria", keywords: "NipeX" });
  assert.match(companies, /procure, subcontract or partner/i);
  assert.match(companies, /supplier\/vendor registration/i);
  assert.match(contracts, /tenders, RFQs, EOIs, vendor registration/i);
  assert.match(contracts, /NipeX/i);
  assert.doesNotMatch(contracts, /job vacancy|employment application/i);
});

test("marine source URLs accept public HTTPS and reject unsafe or non-HTTPS URLs", () => {
  assert.equal(marinePublicHttpsUrl("https://www.example.com/vendor"), "https://www.example.com/vendor");
  assert.equal(marinePublicHttpsUrl("http://example.com"), null);
  assert.equal(marinePublicHttpsUrl("https://user:pass@example.com"), null);
  assert.equal(marinePublicHttpsUrl("https://127.0.0.1/admin"), null);
  assert.equal(marinePublicHttpsUrl("https://192.168.1.2/private"), null);
  assert.equal(marinePublicHttpsUrl("https://localhost"), null);
  assert.equal(marinePublicHttpsUrl("not a url"), null);
});

test("marine source domain normalization removes www and lowercases", () => {
  assert.equal(marineDomainOf("https://www.Example.COM/path"), "example.com");
  assert.equal(marineDomainOf("invalid"), "");
});

test("contract type inference distinguishes RFQ, EOI, vendor registration and tender", () => {
  assert.equal(inferMarineContractType("Request for Quotation - Vessel Charter"), "rfq");
  assert.equal(inferMarineContractType("Expression of Interest for Marine Logistics"), "eoi");
  assert.equal(inferMarineContractType("Supplier Registration Portal"), "vendor_registration");
  assert.equal(inferMarineContractType("Invitation to Bid for Offshore Services"), "tender");
  assert.equal(inferMarineContractType("General corporate news"), "unknown");
});

test("pipeline statuses are controlled and text input is bounded", () => {
  assert.ok(marineContractStatuses.includes("qualified"));
  assert.ok(!marineContractStatuses.includes("sent" as never));
  assert.equal(cleanMarineText("  a\n b  ", 3), "a b");
  assert.equal(cleanMarineText({ unsafe: true }), "");
});

import { buildMarineContactDraft } from "../lib/project-bezos/contact-form-draft";

test("company contact form drafts expose missing facts instead of inventing capabilities", () => {
  const draft = buildMarineContactDraft("Example Offshore", { businessName: "MarineCo", contactName: "A Person" });
  assert.match(draft.subject, /Example Offshore/);
  assert.match(draft.message, /\[ADD ONLY THE PRODUCTS OR SERVICES YOUR BUSINESS CAN SUPPLY\]/);
  assert.match(draft.message, /\[ADD VERIFIED OPERATING LOCATIONS\]/);
  assert.match(draft.message, /\[YOUR BUSINESS EMAIL\]/);
  assert.doesNotMatch(draft.message, /owns a vessel|certified operator|has a fleet/i);
});

test("company contact form drafts use only the supplied business profile facts", () => {
  const draft = buildMarineContactDraft("Example Offshore", {
    businessName: "MarineCo", contactName: "A Person", email: "ops@example.com", phone: "+2348000000000",
    services: "Tugboat charter and port support", operatingArea: "Onne and Port Harcourt", capabilityNotes: "Can coordinate local port logistics"
  });
  assert.match(draft.message, /Tugboat charter and port support/);
  assert.match(draft.message, /Onne and Port Harcourt/);
  assert.match(draft.message, /Can coordinate local port logistics/);
  assert.equal(draft.values.email, "ops@example.com");
  assert.equal(draft.values.phone, "+2348000000000");
});

test("all marine services search remains available as a manufacturing subcategory", () => {
  const query = buildMarineSearchQuery({ mode: "companies", service: "All marine services", location: "Nigeria" });
  for (const category of ["offshore support vessel charter", "tugboats and barges", "ship chandling and marine supplies", "port and terminal support", "vessel maintenance and repair", "mooring and towing", "diving and subsea support", "marine equipment procurement", "crew supply and manning", "waste management and environmental services"]) {
    assert.match(query, new RegExp(category.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"));
  }
});

test("manufacturing company discovery covers diverse sectors and official supplier pages", () => {
  const query = buildManufacturingSearchQuery({ mode: "companies", service: "All manufacturing sectors", location: "Nigeria", keywords: "Lagos factories" });
  for (const sector of ["pharmaceuticals", "food and beverage", "chemicals", "plastics", "textiles", "electronics", "automotive", "building materials", "machinery", "metals", "packaging", "agro-processing"]) {
    assert.match(query, new RegExp(sector, "i"));
  }
  assert.match(query, /supplier\/vendor registration/i);
  assert.match(query, /public contact forms/i);
});

test("manufacturing procurement discovery searches tenders, RFQs and vendor registration", () => {
  const query = buildManufacturingSearchQuery({ mode: "contracts", service: "pharmaceuticals and medical products", location: "West Africa" });
  assert.match(query, /tenders, RFQs, EOIs, vendor registration/i);
  assert.match(query, /contract manufacturing/i);
  assert.match(query, /raw-material supply/i);
  assert.doesNotMatch(query, /job vacancy|employment application/i);
});


test("manufacturing company search excludes generic databases and returns individual companies once", () => {
  const results = filterIndividualCompanyResults([
    { title: "European manufacturers database | Europe EmailData", url: "https://europe-emaildata.example/database", content: "A database of manufacturers." },
    { title: "Acme Packaging | Official manufacturer", url: "https://www.acme.example/about", content: "Packaging manufacturer." },
    { title: "Acme Packaging contact", url: "https://acme.example/contact", content: "Contact Acme." },
    { title: "Kompass company directory", url: "https://www.kompass.com/directory", content: "Company directory." },
    { title: "Northstar Plastics", url: "https://northstar.example", content: "Official manufacturer website." }
  ]);
  assert.deepEqual(results.map((item) => item.title), ["Acme Packaging | Official manufacturer", "Northstar Plastics"]);
});

test("manufacturing company search explicitly requests one named company per result", () => {
  const query = buildManufacturingSearchQuery({ mode: "companies", service: "plastics and rubber", location: "Europe" });
  assert.match(query, /separate result for each individual company/i);
  assert.match(query, /exclude generic manufacturer databases/i);
  assert.match(query, /official manufacturer websites/i);
});
