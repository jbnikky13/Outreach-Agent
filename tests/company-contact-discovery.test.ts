import test from "node:test";
import assert from "node:assert/strict";
import { inspectOfficialHtmlForm, discoverOfficialCompanyContact, contactLinkMatches } from "../lib/server/company-contact-discovery";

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

test("routes GET and unsupported fields away from automation while preserving CAPTCHA handoff and hidden tokens", () => {
  const getForm = inspectOfficialHtmlForm('<form method="get"><input name="email"></form>', "https://manufacturer.example/contact");
  assert.equal(getForm?.method, "GET");
  assert.match(getForm?.manualReason || "", /GET/);
  const captcha = inspectOfficialHtmlForm('<form method="post"><input name="email"></form><div class="g-recaptcha"></div>', "https://manufacturer.example/contact");
  assert.equal(captcha?.method, "POST");
  assert.equal(captcha?.manualReason, null);
  assert.equal(captcha?.captchaHandoffExpected, true);
  const file = inspectOfficialHtmlForm('<form method="post"><input name="attachment" type="file"></form>', "https://manufacturer.example/contact");
  assert.match(file?.manualReason || "", /unsupported/i);
  const token = inspectOfficialHtmlForm('<form method="post"><input type="hidden" name="csrf" value="token"><input name="email"></form>', "https://manufacturer.example/contact");
  assert.equal(token?.manualReason, null);
  assert.deepEqual(token?.fields.map(field => field.name), ["email"]);
  const optionalUnsupported = inspectOfficialHtmlForm('<form method="post"><input name="email" type="email" required><input name="newsletter" type="checkbox"></form>', "https://manufacturer.example/contact");
  assert.equal(optionalUnsupported?.manualReason, null);
  const requiredUnsupported = inspectOfficialHtmlForm('<form method="post"><input name="email" type="email" required><input name="consent" type="checkbox" required></form>', "https://manufacturer.example/contact");
  assert.match(requiredUnsupported?.manualReason || "", /unsupported/i);
  const idOnly = inspectOfficialHtmlForm('<form method="post"><input id="message" type="text" required></form>', "https://manufacturer.example/contact");
  assert.equal(idOnly?.fields[0]?.id, "message");
});

test("prefers contact forms over newsletter signup forms on the same page", () => {
  const html = '<form id="newsletter" action="/subscribe" method="post"><input name="email"></form><form id="contact-us" action="/contact/send" method="post"><input name="company" required><input name="email" required><textarea name="message" required></textarea><button type="submit">Send inquiry</button></form>';
  const form = inspectOfficialHtmlForm(html, "https://manufacturer.example/contact");
  assert.equal(form?.action, "https://manufacturer.example/contact/send");
  assert.deepEqual(form?.fields.map(field => field.name), ["company","email","message"]);
});


test("prefers a compatible contact form over a larger unsupported form", () => {
  const html = '<form id="large-request" method="post"><input name="email" type="email" required><input name="attachment" type="file"><input name="extra1"><input name="extra2"><input name="extra3"></form><form id="contact-us" method="post"><input name="name" required><input name="email" type="email" required><textarea name="message" required></textarea></form>';
  const form = inspectOfficialHtmlForm(html, "https://manufacturer.example/contact");
  assert.equal(form?.manualReason, null);
  assert.deepEqual(form?.fields.map(field => field.name), ["name", "email", "message"]);
});

test("does not treat directories or article search results as company leads", async () => {
  assert.equal(await discoverOfficialCompanyContact("https://www.kompass.com/company/sample", "Sample company directory"), null);
  assert.equal(await discoverOfficialCompanyContact("https://example.com/news", "Manufacturing industry news article"), null);
});


test("ignores Shopify newsletter updates[] forms and keeps the real contact inquiry form", () => {
  const html = '<form action="/" method="post"><input type="email" name="contact[email]"><input type="hidden" name="contact[tags]" value="newsletter"><input type="checkbox" name="updates[]"></form><form id="contact-us" action="/contact" method="post"><input name="first_name" required><input name="last_name" required><input name="email" type="email" required><input name="phone" type="tel"><select name="subject"><option>Sales Inquiry</option><option>Supplier Cooperation</option></select><textarea name="message" required></textarea><button type="submit">Send</button></form>';
  const form = inspectOfficialHtmlForm(html, "https://ghanarubber.com/");
  assert.equal(form?.action, "https://ghanarubber.com/contact");
  assert.deepEqual(form?.fields.map(field => field.name), ["first_name","last_name","email","phone","subject","message"]);
  assert.equal(form?.manualReason, null);
});

test("uses the company identity rather than a collection heading such as Special Offers", async () => {
  const { companyNameFrom } = await import("../lib/server/company-contact-discovery");
  const html = '<title>One-Stop Shop - Shine Disposables – Ghana Rubber Products</title><h1>Special Offers</h1>';
  assert.equal(companyNameFrom(html), "Ghana Rubber Products");
  const structured = '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"Ghana Rubber Products Limited"}</script><h1>Special Offers</h1>';
  assert.equal(companyNameFrom(structured), "Ghana Rubber Products Limited");
});

test("skips cart, search, login and OTP forms and picks the real contact form", () => {
  const html = '<form action="/cart" method="post"><input name="quantity" type="number" required></form>'
    + '<form action="/search" method="get"><input name="q"></form>'
    + '<form action="/account/login" method="post"><input name="email" required><input name="password" type="password" required></form>'
    + '<form action="/otp.html" method="post"><input name="otp" required></form>'
    + '<form action="/contact" method="post"><label for="n">Name</label><input id="n" name="full_name" required><input name="email" type="email" required><textarea name="message" required></textarea></form>';
  const form = inspectOfficialHtmlForm(html, "https://supplier.example/");
  assert.ok(form);
  assert.equal(form.action, "https://supplier.example/contact");
  assert.equal(form.manualReason, null);
});

test("a script-driven form posting to # has no real endpoint and is not selected", () => {
  const form = inspectOfficialHtmlForm('<form action="#" method="post"><input name="name"><textarea name="message"></textarea></form>', "https://supplier.example/");
  assert.equal(form, null);
});

test("a newsletter-style email-only form is not treated as a contact form", () => {
  const form = inspectOfficialHtmlForm('<form action="/signup" method="post"><input name="email" type="email" required></form>', "https://supplier.example/");
  assert.equal(form, null);
});

test("recognizes many inquiry-page wordings, not only the word contact", () => {
  for (const [label, href] of [["Get in touch", "/x"], ["Talk to us", "/x"], ["Request a quote", "/x"], ["Enquiries", "/x"], ["Reach out", "/x"],
    ["Send us a message", "/x"], ["Customer service", "/x"], ["Book a demo", "/x"], ["Our team", "/contact_us"], ["Write to us", "/x"], ["Ask a question", "/rfq-form"]]) {
    assert.equal(contactLinkMatches(label, href), true, label + " " + href);
  }
  assert.equal(contactLinkMatches("Our products", "/products/steel"), false);
});

test("inquiry forms that label their message field differently are still selected", () => {
  const form = inspectOfficialHtmlForm('<form action="/send" method="post"><input name="full_name" required><input name="email" type="email" required><textarea name="query" required></textarea></form>', "https://supplier.example/");
  assert.ok(form);
  assert.equal(form.manualReason, null);
});
