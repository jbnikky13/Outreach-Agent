import test from "node:test";
import assert from "node:assert/strict";
import {
  buildMarineSearchQuery, cleanMarineText, inferMarineContractType,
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
