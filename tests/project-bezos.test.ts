import { test } from "node:test";
import assert from "node:assert/strict";
import { mapContactFields, normalizeWebsite, parseDuckDuckGoResults } from "../lib/server/project-bezos";

test("normalizeWebsite accepts only public HTTPS websites and strips tracking", () => {
  assert.equal(normalizeWebsite("https://Example.com/contact?utm_source=x#form"), "https://example.com/contact");
  assert.equal(normalizeWebsite("http://example.com"), null);
  assert.equal(normalizeWebsite("https://127.0.0.1/admin"), null);
  assert.equal(normalizeWebsite("https://localhost"), null);
  assert.equal(normalizeWebsite("https://user:pass@example.com"), null);
});

test("mapContactFields maps email, name, address and message suggestions", () => {
  const html = '<form><input type="email" name="email" required><input name="full_name"><input name="postal_address"><textarea name="inquiry_message"></textarea><input type="hidden" name="token"></form>';
  const fields = mapContactFields(html, {
    sender_email: "sender@example.com",
    postal_address: "12 Example Road, Lagos",
    personnel_name: "Ada Example",
    inquiry_message: "Please contact me about your services."
  });
  assert.equal(fields.length, 4);
  assert.equal(fields.find(field => field.name === "email")?.suggestedValue, "sender@example.com");
  assert.equal(fields.find(field => field.name === "full_name")?.suggestedValue, "Ada Example");
  assert.equal(fields.find(field => field.name === "postal_address")?.suggestedValue, "12 Example Road, Lagos");
  assert.equal(fields.find(field => field.name === "inquiry_message")?.suggestedValue, "Please contact me about your services.");
  assert.equal(fields.find(field => field.name === "email")?.required, true);
});

test("mapContactFields uses associated human-readable labels and autocomplete hints", () => {
  const html = '<form><label for="reply">Your work email</label><input id="reply" type="text" autocomplete="email" required><label for="office">Postal address</label><input id="office"><label for="note">How can we help?</label><textarea id="note"></textarea></form>';
  const fields = mapContactFields(html, {
    sender_email: "sender@example.com",
    postal_address: "12 Example Road, Lagos",
    personnel_name: "Ada Example",
    inquiry_message: "Please contact me about your services."
  });
  assert.equal(fields.find(field => field.id === "reply")?.suggestedValue, "sender@example.com");
  assert.equal(fields.find(field => field.id === "office")?.suggestedValue, "12 Example Road, Lagos");
  assert.equal(fields.find(field => field.id === "note")?.suggestedValue, "Please contact me about your services.");
});

test("parseDuckDuckGoResults extracts safe external results and deduplicates domains", () => {
  const html = `
    <div class="result results_links">
      <div class="result__body">
        <h2><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fabout%3Futm_source%3Dsearch">Example Company</a></h2>
        <a class="result__snippet">A useful business description &amp; details.</a>
      </div>
    </div>
    <div class="result results_links">
      <h2><a class="result__a" href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.example.com%2Fcontact">Duplicate domain</a></h2>
    </div>
    <div class="result results_links">
      <h2><a class="result__a" href="//duckduckgo.com/l/?uddg=http%3A%2F%2F127.0.0.1%2Fadmin">Unsafe result</a></h2>
    </div>`;
  const results = parseDuckDuckGoResults(html, 10);
  assert.equal(results.length, 1);
  assert.equal(results[0].name, "Example Company");
  assert.equal(results[0].website, "https://example.com/about");
  assert.match(results[0].snippet, /business description & details/);
});
