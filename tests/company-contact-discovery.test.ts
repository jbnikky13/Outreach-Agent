import test from "node:test";
import assert from "node:assert/strict";
import { inspectOfficialHtmlForm, discoverOfficialCompanyContact } from "../lib/server/company-contact-discovery";

test("inspects actual HTML form names, labels, required flags and select options", () => {
  const html = '<form action="/supplier" method="post"><label for="contact">Contact person</label><input id="contact" name="contact_person" required><input name="email" type="email" required><select name="supplier_type"><option>Manufacturer</option><option>Distributor</option></select><textarea name="message"></textarea></form>';
  const form = inspectOfficialHtmlForm(html, "https://manufacturer.example/contact");
  assert.ok(form);
  assert.equal(form.action, "https://manufacturer.example/supplier");
  assert.equal(form.method, "POST");
  assert.deepEqual(form.fields.map(field => field.name), ["contact_person", "email", "supplier_type", "message"]);
  assert.equal(form.fields[0].label, "Contact person");
  assert.equal(form.fields[0].required, true);
  assert.deepEqual(form.fields[2].options, ["Manufacturer", "Distributor"]);
  assert.equal(form.manualReason, null);
});

test("routes GET, CAPTCHA and unsupported form requirements to manual submission", () => {
  const getForm = inspectOfficialHtmlForm('<form method="get"><input name="email"></form>', "https://manufacturer.example/contact");
  assert.equal(getForm?.method, "GET");
  const captcha = inspectOfficialHtmlForm('<form method="post"><input name="email"></form><div class="g-recaptcha"></div>', "https://manufacturer.example/contact");
  assert.match(captcha?.manualReason || "", /CAPTCHA|anti-bot/i);
  const file = inspectOfficialHtmlForm('<form method="post"><input name="attachment" type="file"></form>', "https://manufacturer.example/contact");
  assert.match(file?.manualReason || "", /Unsupported/i);
  const token = inspectOfficialHtmlForm('<form method="post"><input type="hidden" name="csrf" value="token"><input name="email"></form>', "https://manufacturer.example/contact");
  assert.match(token?.manualReason || "", /Hidden verification/i);
});

test("does not treat directories or article search results as company leads", async () => {
  assert.equal(await discoverOfficialCompanyContact("https://www.kompass.com/company/sample", "Sample company directory"), null);
  assert.equal(await discoverOfficialCompanyContact("https://example.com/news", "Manufacturing industry news article"), null);
});
