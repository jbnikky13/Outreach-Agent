import test from "node:test";
import assert from "node:assert/strict";
import { buildMarineContactDraft, DEFAULT_CONTACT_INQUIRY } from "../lib/project-bezos/contact-form-draft";

test("builds the standard editable contact-form profile from saved workspace details", () => {
  const draft = buildMarineContactDraft("Example Company", {
    businessName: "Acme Supplies", contactName: "Ada Example", country: "Nigeria",
    streetAddress: "12 Example Road", city: "Port Harcourt", state: "Rivers",
    zipCode: "500001", email: "ada@example.test", phone: "+2348000000000"
  });
  assert.deepEqual(draft.values, {
    country: "Nigeria", full_name: "Ada Example", organization: "Acme Supplies",
    street_address: "12 Example Road", city: "Port Harcourt", state: "Rivers",
    zip_code: "500001", phone: "+2348000000000", email: "ada@example.test",
    message: DEFAULT_CONTACT_INQUIRY
  });
});

test("uses the default inquiry unless a workspace-specific editable message is saved", () => {
  assert.equal(buildMarineContactDraft("Example", {}).values.message, DEFAULT_CONTACT_INQUIRY);
  assert.equal(buildMarineContactDraft("Example", { inquiryMessage: "Custom enquiry." }).values.message, "Custom enquiry.");
});
