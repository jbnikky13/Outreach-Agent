import test from "node:test";
import assert from "node:assert/strict";
import { companyNameSimilarity } from "../lib/server/company-registry-discovery";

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
