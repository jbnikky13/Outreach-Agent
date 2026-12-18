import test from "node:test";
import assert from "node:assert/strict";
import {
  buildCompanyDiscoveryQuery, isNonCompanyResult, buildManufacturingSearchQuery, buildMarineSearchQuery, cleanMarineText, filterIndividualCompanyResults, inferMarineContractType,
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

test("company contact form drafts use the requested default inquiry and only supplied profile fields", () => {
  const draft = buildMarineContactDraft("Example Offshore", { businessName: "MarineCo", contactName: "A Person" });
  assert.equal(draft.subject, "Upcoming project enquiry");
  assert.match(draft.message, /We would love to procure your services/);
  assert.equal(draft.values.organization, "MarineCo");
  assert.equal(draft.values.full_name, "A Person");
});

test("company contact form drafts use a workspace-customized message and supplied contact details", () => {
  const draft = buildMarineContactDraft("Example Offshore", {
    businessName: "MarineCo", contactName: "A Person", email: "ops@example.com", phone: "+2348000000000",
    country: "Nigeria", streetAddress: "12 Example Road", city: "Port Harcourt", state: "Rivers", zipCode: "500001",
    inquiryMessage: "Custom introduction."
  });
  assert.equal(draft.message, "Custom introduction.");
  assert.equal(draft.values.country, "Nigeria");
  assert.equal(draft.values.street_address, "12 Example Road");
  assert.equal(draft.values.city, "Port Harcourt");
  assert.equal(draft.values.state, "Rivers");
  assert.equal(draft.values.zip_code, "500001");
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


test("industry-aware search routes marine services separately from manufacturing", async () => {
  const { buildCompanySearchQuery, isMarineIndustry } = await import("../lib/server/marine-discovery");
  const marine = buildCompanySearchQuery({ mode: "companies", service: "Marine services: Tugboats and barges", location: "Port Harcourt, Nigeria" });
  const manufacturing = buildCompanySearchQuery({ mode: "companies", service: "pharmaceuticals and medical products", location: "Lagos, Nigeria" });
  assert.equal(isMarineIndustry("Marine services: Tugboats and barges"), true);
  assert.equal(isMarineIndustry("All manufacturing sectors"), false);
  assert.match(marine, /tugboats and barges/i);
  assert.match(marine, /vessel owners\/operators/i);
  assert.doesNotMatch(marine, /manufacturers and industrial companies/i);
  assert.match(manufacturing, /manufacturers and industrial companies/i);
});

test("company discovery query is short and uses the chosen country and service, not oil-and-gas buyer terms", () => {
  const query = buildCompanyDiscoveryQuery({ service: "Marine services: Ship chandling and marine supplies", location: "Dubai, UAE" });
  assert.equal(query, "Ship chandling and marine supplies companies Dubai, UAE official website contact");
  assert.doesNotMatch(query, /oil and gas|EPC|Nigeria/i);
});

test("non-company pages are rejected: articles, social, encyclopedia, news and directories", () => {
  assert.equal(isNonCompanyResult({ title: "Top 10 ship chandlers in Dubai", url: "https://www.gulfshipchandlers.ae/" }), true);
  assert.equal(isNonCompanyResult({ title: "Gulf Ship Chandlers", url: "https://www.linkedin.com/company/gulf-ship-chandlers" }), true);
  assert.equal(isNonCompanyResult({ title: "Ship chandler", url: "https://en.wikipedia.org/wiki/Ship_chandler" }), true);
  assert.equal(isNonCompanyResult({ title: "Port news", url: "https://www.lloydslist.com/ll/news/article" }), true);
  assert.equal(isNonCompanyResult({ title: "Marine news", url: "https://almarine.ae/news/2026/launch" }), true);
  assert.equal(isNonCompanyResult({ title: "Ship chandlers directory", url: "https://example.com/directory" }), true);
  assert.equal(isNonCompanyResult({ title: "Al Marine Services", url: "https://almarine.ae/contact" }), false);
  assert.equal(isNonCompanyResult({ title: "Gulf Ship Chandlers LLC", url: "https://gulfshipchandlers.ae/" }), false);
});

test("escaped HTML from scraped pages is converted to readable text", async () => {
  const { cleanMarineText: clean } = await import("../lib/server/marine-discovery");
  const escaped = '&lt;div class="elementor-widget-container"&gt;&lt;p&gt;&lt;span&gt;JAK Maritime&lt;/span&gt; is a marine company &amp; supplier.&lt;/p&gt;&lt;/div&gt;';
  assert.equal(clean(escaped), 'JAK Maritime is a marine company & supplier.');
  assert.equal(clean("<script>alert(1)</script>Ship &amp; chandler&nbsp;Dubai"), "Ship & chandler Dubai");
});

test("complaint, FAQ and policy pages are not treated as companies", () => {
  assert.equal(isNonCompanyResult({ title: "What happens after you submit a complaint?", url: "https://www.adportsgroup.com/contact-us/" }), true);
  assert.equal(isNonCompanyResult({ title: "FAQs for suppliers", url: "https://example-marine.ae/faq" }), true);
  assert.equal(isNonCompanyResult({ title: "Privacy policy", url: "https://example-marine.ae/privacy-policy" }), true);
});
