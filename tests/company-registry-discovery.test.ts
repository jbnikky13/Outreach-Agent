import test from "node:test";
import assert from "node:assert/strict";
import { companyNameSimilarity, parseRegistryCsv } from "../lib/server/company-registry-discovery";

test("registry company name matches the official website name after legal suffix normalization", () => {
  assert.equal(companyNameSimilarity("Nigerian Industrial Plastics Limited", "Nigerian Industrial Plastics"), 1);
});

test("registry company name accepts shared distinctive tokens", () => {
  assert.ok(companyNameSimilarity("ABC Manufacturing Nigeria Ltd", "ABC Manufacturing") >= 0.5);
});

test("registry company name rejects unrelated official websites", () => {
  assert.equal(companyNameSimilarity("ABC Manufacturing Limited", "XYZ Energy Services"), 0);
});

test("registry company name matching is case insensitive", () => {
  assert.equal(companyNameSimilarity("ACME INDUSTRIES PLC", "Acme Industries"), 1);
});

test("public registry CSV import maps company and registration columns", () => {
  const rows = parseRegistryCsv('Company Name,RC Number,Status,Country\nAcme Manufacturing,RC123,Active,ng', "ng");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source, "manual");
  assert.equal(rows[0].companyName, "Acme Manufacturing");
  assert.equal(rows[0].registrationNumber, "RC123");
  assert.equal(rows[0].jurisdictionCode, "ng");
});

test("public registry CSV import skips rows without company identity", () => {
  const rows = parseRegistryCsv('company_name,registration_number\n,\nAcme,RC1', "ng");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].companyName, "Acme");
});

test("Companies House CSV headers are accepted by the free bulk-data importer", () => {
  const rows = parseRegistryCsv('CompanyName,CompanyNumber,CompanyStatus,RegAddress.AddressLine1,RegAddress.PostTown\nExample UK Ltd,01234567,active,1 High Street,London', "gb");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].companyName, "Example UK Ltd");
  assert.equal(rows[0].registrationNumber, "01234567");
  assert.equal(rows[0].jurisdictionCode, "gb");
});
