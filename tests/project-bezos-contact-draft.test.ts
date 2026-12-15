import test from "node:test";
import assert from "node:assert/strict";
import { buildMarineContactDraft } from "../lib/project-bezos/contact-form-draft";

test("builds an editable contact draft from saved workspace profile facts", () => {
  const draft = buildMarineContactDraft("Example Manufacturing", {
    businessName: "Acme Supplies",
    contactName: "Ada Example",
    email: "ada@example.test",
    phone: "+2348000000000",
    services: "Industrial packaging",
    operatingArea: "Nigeria",
    capabilityNotes: "ISO certification verified"
  });
  assert.equal(draft.values.full_name, "Ada Example");
  assert.equal(draft.values.business_name, "Acme Supplies");
  assert.equal(draft.values.email, "ada@example.test");
  assert.match(draft.values.subject, /Example Manufacturing/);
  assert.match(draft.values.message, /Industrial packaging/);
  assert.match(draft.values.message, /ISO certification verified/);
});

test("uses explicit placeholders instead of inventing missing profile facts", () => {
  const draft = buildMarineContactDraft("Example Manufacturing", {});
  assert.equal(draft.values.full_name, "[YOUR NAME]");
  assert.equal(draft.values.business_name, "[YOUR BUSINESS NAME]");
  assert.match(draft.values.message, /\[ADD ONLY THE PRODUCTS OR SERVICES YOUR BUSINESS CAN SUPPLY\]/);
});
