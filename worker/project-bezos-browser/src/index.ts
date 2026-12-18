import puppeteer from "@cloudflare/puppeteer";
import {
  ApprovedJob, claimOnce, classifySubmissionResult, detectManualBarrier,
  hasPublicDns, isPublicHttpsUrl, validateApprovedJob, verifyDraftFingerprint
} from "./security";

interface Env {
  BROWSER: Parameters<typeof puppeteer.launch>[0];
  SUBMISSION_LOCK: DurableObjectNamespace;
  APP_HMAC_SECRET: string;
  STAGING_TEST_MODE: string;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}

function hex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

async function verifySignature(secret: string, timestamp: string, body: string, signature: string): Promise<boolean> {
  if (!/^\d{10,13}$/.test(timestamp) || Math.abs(Date.now() - Number(timestamp)) > 60_000 || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(timestamp + "." + body)));
  return expected.length === signature.length && [...expected].reduce((acc, char, i) => acc | (char.charCodeAt(0) ^ signature[i].charCodeAt(0)), 0) === 0;
}

async function inspectRenderedContactPage(env: Env, targetUrl: string) {
  const browser = await puppeteer.launch(env.BROWSER);
  try {
    const page = await browser.newPage();
    const origin = new URL(targetUrl).origin;
    const cdnHosts = ["cdnjs.cloudflare.com","cdn.jsdelivr.net","unpkg.com","ajax.googleapis.com","code.jquery.com"];
    const hostCache = new Map<string, Promise<boolean>>();
    await page.setRequestInterception(true);
    page.on("request", request => {
      void (async () => {
        try {
          const url = new URL(request.url());
          if (["data:","about:"].includes(url.protocol) || url.origin === origin) {
            await request.continue();
            return;
          }
          const host = url.hostname.toLowerCase();
          if (!isPublicHttpsUrl(url.toString())) {
            await request.abort("blockedbyclient");
            return;
          }
          let check = hostCache.get(host);
          if (!check) {
            check = hasPublicDns(host);
            hostCache.set(host, check);
          }
          if (!await check) {
            await request.abort("blockedbyclient");
            return;
          }
          const isStatic = request.method().toUpperCase() === "GET" && (
            ["image","stylesheet","font","media"].includes(request.resourceType()) ||
            (request.resourceType() === "script" && cdnHosts.includes(host))
          );
          await (isStatic ? request.continue() : request.abort("blockedbyclient"));
        } catch {
          try { await request.abort("blockedbyclient"); } catch { /* request already settled */ }
        }
      })();
    });
    const response = await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 9000 });
    await page.waitForSelector("form", { timeout: 2500 }).catch(() => undefined);
    await new Promise(resolve => setTimeout(resolve, 200));
    const inspection = await page.evaluate(() => {
      const forms = [...document.forms].map((form, index) => {
        const controls = Array.from(form.elements) as Array<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement>;
        const fields = controls
          .filter((element): element is HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement =>
            element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement)
          .filter(element => !["hidden","submit","button","reset","image"].includes((element instanceof HTMLInputElement ? element.type : "").toLowerCase()))
          .map(element => {
            const label = element.labels?.[0]?.innerText || element.closest("label")?.textContent || "";
            return {
              name: element.name || "", id: element.id || "",
              type: element instanceof HTMLTextAreaElement ? "textarea" : element instanceof HTMLSelectElement ? "select" : (element.type || "text").toLowerCase(),
              required: element.required, disabled: element.disabled,
              readOnly: "readOnly" in element ? element.readOnly : false,
              label: label.trim().slice(0,160),
              placeholder: "placeholder" in element ? (element.placeholder || "").slice(0,160) : "",
              autocomplete: "autocomplete" in element ? element.autocomplete : "",
              options: element instanceof HTMLSelectElement ? [...element.options].map(option => ({ value: option.value, label: (option.textContent || "").trim().slice(0,120) })).slice(0,80) : []
            };
          });
        const submitControls = controls.filter(element =>
          (element instanceof HTMLButtonElement && (element.type || "submit") === "submit") ||
          (element instanceof HTMLInputElement && ["submit","image"].includes(element.type.toLowerCase()))
        ).map(element => ({
          name: element.name || "",
          value: "value" in element ? String(element.value || "").slice(0,120) : "",
          text: (element.textContent || "").trim().slice(0,120),
          formAction: "formAction" in element ? element.formAction : ""
        }));
        return {
          index, id: form.id || "", name: form.getAttribute("name") || "",
          action: form.action || location.href, method: (form.method || "get").toUpperCase(),
          enctype: form.enctype || "", fields, submitControls,
          context: (form.id + " " + form.getAttribute("name") + " " + form.className + " " + form.getAttribute("aria-label")).slice(0,300)
        };
      });
      const bodyText = (document.body?.innerText || "").slice(0,12000);
      const captchaExpected = /captcha|recaptcha|hcaptcha|turnstile|verify you are human|security challenge/i.test(bodyText) ||
        [...document.querySelectorAll("iframe")].some(frame => /captcha|recaptcha|hcaptcha|turnstile|challenges\.cloudflare\.com/i.test(frame.src));
      return { title: document.title, bodyText, captchaExpected, forms };
    });
    return {
      status: "inspected",
      pageUrl: page.url(),
      httpStatus: response?.status() ?? null,
      title: inspection.title,
      bodyText: inspection.bodyText,
      captchaExpected: inspection.captchaExpected,
      forms: inspection.forms
    };
  } catch (error) {
    return { status: "inspection_failed", errorCode: "BROWSER_INSPECTION_FAILED", message: error instanceof Error ? error.message.slice(0,200) : "The live form could not be inspected." };
  } finally {
    await browser.close().catch(() => undefined);
  }
}

async function runApprovedSubmission(env: Env, job: ApprovedJob, existingSessionId?: string, resumePhase: "before_submit" | "after_submit" = "before_submit") {
  const browser = existingSessionId
    ? await puppeteer.connect(env.BROWSER, existingSessionId)
    : await puppeteer.launch(env.BROWSER, { keep_alive: 600000 });
  let preserveBrowser = false;
  try {
    const existingPages = existingSessionId ? await browser.pages() : [];
    const page = existingPages.find(candidate => candidate.url().startsWith(job.formUrl)) || existingPages[0] || await browser.newPage();
    page.setDefaultNavigationTimeout(25_000);
    page.setDefaultTimeout(8_000);
    const origin = new URL(job.formUrl).origin;
    const publicHostCache = new Map<string, Promise<boolean>>();
    const isCaptchaProvider = (host: string, path: string) =>
      /(^|\.)hcaptcha\.com$/i.test(host) ||
      /(^|\.)recaptcha\.net$/i.test(host) ||
      ((host === "google.com" || host === "www.google.com" || host === "www.gstatic.com") && /recaptcha/i.test(path)) ||
      host === "challenges.cloudflare.com" ||
      (host === "cloudflare.com" && path.includes("/cdn-cgi/challenge-platform/"));
    const isTrustedStaticCdn = (host: string) =>
      ["cdnjs.cloudflare.com","cdn.jsdelivr.net","unpkg.com","ajax.googleapis.com","code.jquery.com"].includes(host);
    await page.setRequestInterception(true);
    page.on("request", request => {
      void (async () => {
        try {
          const url = new URL(request.url());
          if (["data:", "about:"].includes(url.protocol) || url.origin === origin) {
            await request.continue();
            return;
          }
          if (!isPublicHttpsUrl(url.toString())) {
            await request.abort("blockedbyclient");
            return;
          }
          const host = url.hostname.toLowerCase();
          let publicHost = publicHostCache.get(host);
          if (!publicHost) {
            publicHost = hasPublicDns(host);
            publicHostCache.set(host, publicHost);
          }
          if (!await publicHost) {
            await request.abort("blockedbyclient");
            return;
          }
          const method = request.method().toUpperCase();
          const resourceType = request.resourceType();
          const captchaProvider = isCaptchaProvider(host, url.pathname);
          const isSubframeNavigation = request.isNavigationRequest() && request.frame() !== page.mainFrame();
          const allowCaptchaRequest = captchaProvider && (
            (isSubframeNavigation && method === "GET") ||
            (["GET","POST","OPTIONS"].includes(method) && ["script","xhr","fetch","image","stylesheet","font","document"].includes(resourceType))
          );
          const allowStaticAsset = method === "GET" && (
            ["image","stylesheet","font","media"].includes(resourceType) ||
            (resourceType === "script" && isTrustedStaticCdn(host))
          );
          if (allowCaptchaRequest || allowStaticAsset) await request.continue();
          else await request.abort("blockedbyclient");
        } catch {
          try { await request.abort("blockedbyclient"); } catch { /* request already settled */ }
        }
      })();
    });

    const response = existingSessionId ? null : await page.goto(job.formUrl, { waitUntil: "domcontentloaded", timeout: 25_000 });
    await page.waitForFunction((action: string) => [...document.forms].some(form => (form.action || location.href) === action), { timeout: 5000 }, job.formActionUrl).catch(() => undefined);
    const httpStatus = response?.status();
    const title = await page.title();
    const bodyText = await page.evaluate(() => (document.body?.innerText || "").slice(0, 20_000));
    const initialHtml = await page.content();
    const captchaPattern = /captcha|recaptcha|hcaptcha|turnstile|verify you are human|security challenge|cf-chl-/i;
    const pauseForHuman = async (phase: "before_submit" | "after_submit") => {
      const cdp = await page.createCDPSession();
      const liveView = await cdp.send("Cloudflare.getLiveView", { mode: "tab", expiresInMs: 3600000 }) as { devtoolsFrontendUrl?: string };
      await cdp.send("Cloudflare.handoff", {
        instructions: "Please complete the CAPTCHA or human verification on this page. Do not submit a different form. When finished, choose Done in Live View and then use the Project Bezos Resume action in Telegram.",
        timeout: 1800000
      }).catch(() => undefined);
      const sessionId = browser.sessionId();
      browser.disconnect();
      preserveBrowser = true;
      return { status: "captcha_required" as const, errorCode: "CAPTCHA_HANDOFF", message: "Human verification is required. Complete it in the secure Live View, then resume this same submission from Telegram.", liveViewUrl: liveView.devtoolsFrontendUrl || "", sessionId, resumePhase: phase };
    };
    const hasVisibleChallengeWidget = await page.evaluate(() => {
      const selectors = 'iframe[src*="recaptcha"],iframe[src*="hcaptcha"],iframe[src*="challenges.cloudflare.com"],[class*="cf-turnstile"],[id*="cf-challenge"]';
      return [...document.querySelectorAll(selectors)].some(element => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
      });
    });
    let handoffStillActive = false;
    if (existingSessionId) {
      const resumeCdp = await page.createCDPSession();
      const handoffState = await resumeCdp.send("Cloudflare.getHandoffState").catch(() => ({ active: false })) as { active?: boolean };
      handoffStillActive = handoffState.active === true;
      await resumeCdp.detach().catch(() => undefined);
    }
    const hasCaptcha = captchaPattern.test(page.url() + " " + title + " " + bodyText) ||
      (hasVisibleChallengeWidget && (!existingSessionId || handoffStillActive));
    if (hasCaptcha) return await pauseForHuman(resumePhase);
    if (resumePhase === "after_submit") {
      const result = classifySubmissionResult({ httpStatus, finalUrl: page.url(), title, bodyText });
      return result.status === "submitted" ? result : { status: "attempted" as const, errorCode: "POST_SUBMIT_CHALLENGE_UNCONFIRMED", message: "Human verification was completed after the submit action, but the company site did not confirm receipt. Do not submit again automatically." };
    }
    const formInfo = await page.evaluate((input: { approvedAction: string; approvedFieldNames: string[] }) => {
      const approvedAction = input.approvedAction;
      const approvedFieldNames = new Set(input.approvedFieldNames);
      const forms = [...document.forms].map((form, index) => {
        const controls = Array.from(form.elements) as Array<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement>;
        const fields = controls
          .filter((el): el is HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement =>
            el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement)
          .map(el => {
            const label = el.id ? document.querySelector('label[for="' + CSS.escape(el.id) + '"]')?.textContent?.trim() : el.closest("label")?.textContent?.trim();
            return {
              name: el.name, id: el.id,
              type: el instanceof HTMLTextAreaElement ? "textarea" : el instanceof HTMLSelectElement ? "select" : (el.type || "text").toLowerCase(),
              required: el.required, disabled: el.disabled, readOnly: "readOnly" in el ? el.readOnly : false,
              label: (label || "").slice(0, 160), placeholder: "placeholder" in el ? (el.placeholder || "").slice(0, 160) : "",
              autocomplete: "autocomplete" in el ? el.autocomplete : "",
              options: el instanceof HTMLSelectElement ? [...el.options].map(option => ({value: option.value, label: (option.textContent || "").trim().slice(0,120)})).slice(0,80) : []
            };
          });
        const submitControls = controls.filter(el =>
          (el instanceof HTMLButtonElement && (el.type || "submit") === "submit") ||
          (el instanceof HTMLInputElement && ["submit","image"].includes(el.type.toLowerCase()))
        ).map(el => ({name: el.name || "", value: "value" in el ? String(el.value || "").slice(0,120) : "", text: (el.textContent || "").trim().slice(0,120), formAction: "formAction" in el ? el.formAction : ""}));
        const matchedFields = fields.filter(field => approvedFieldNames.has(field.name) || approvedFieldNames.has(field.id)).length;
        return { index, action: form.action || location.href, method: (form.method || "get").toUpperCase(),
          fields, submitControls, matchedFields, matchesApprovedAction: (form.action || location.href) === approvedAction };
      });
      const selected = forms.filter(form => form.matchesApprovedAction).sort((a, b) => b.matchedFields - a.matchedFields)[0];
      return { count: forms.length, selected: selected || null, forms: forms.map(({index,action,method,fields,submitControls,matchesApprovedAction}) => ({index,action,method,fieldCount:fields.length,submitControls,matchesApprovedAction})) };
    }, { approvedAction: job.formActionUrl, approvedFieldNames: job.draftSnapshot.fieldHints.flatMap(field => [field.name || "", field.id || ""]).filter(Boolean) });
    const selectedForm = formInfo.selected;
    const inspectedFields = selectedForm?.fields ?? [];
    const barrier = detectManualBarrier({ url: page.url(), title, bodyText, html: initialHtml, fields: inspectedFields });
    if (barrier) return { status: "manual_required" as const, errorCode: "MANUAL_BARRIER", message: barrier };
    if (!selectedForm || !isPublicHttpsUrl(selectedForm.action) || new URL(selectedForm.action).origin !== origin) {
      return { status: "manual_required" as const, errorCode: "FORM_CHANGED", message: "No live form matches the exact approved action on the verified HTTPS origin." };
    }
    if (selectedForm.method !== "POST") {
      return { status: "manual_required" as const, errorCode: "FORM_METHOD_UNSUPPORTED", message: "Only POST forms are eligible; GET forms are not submitted to avoid placing personal data in URLs." };
    }
    if (selectedForm.submitControls.length > 0 && !selectedForm.submitControls.some(control => !control.formAction || control.formAction === selectedForm.action)) {
      return { status: "manual_required" as const, errorCode: "SUBMIT_CONTROL_UNSUPPORTED", message: "The form submit button overrides the approved form destination." };
    }

    const hints = job.draftSnapshot.fieldHints.filter(field => (field.name || field.id) && field.name !== "__submission__");
    const proposedValues = job.draftSnapshot.proposedValues;
    const semanticFields: Array<{ key: string; aliases: string[] }> = [
      { key: "country", aliases: ["country", "nation"] },
      { key: "organization", aliases: ["organization", "organisation", "company name", "company", "business name"] },
      { key: "name", aliases: ["full name", "contact name", "your name", "name"] },
      { key: "address", aliases: ["street address", "address line", "street", "address"] },
      { key: "city", aliases: ["city", "town"] },
      { key: "state", aliases: ["state", "province", "region"] },
      { key: "zip", aliases: ["postal code", "postcode", "zip code", "zip"] },
      { key: "phone", aliases: ["telephone", "mobile number", "phone number", "phone"] },
      { key: "email", aliases: ["e mail", "email"] },
      { key: "subject", aliases: ["subject"] },
      { key: "message", aliases: ["message", "comments", "inquiry", "enquiry", "details", "description"] }
    ];
    const normalizeField = (value: string) => value.toLowerCase().replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[^a-z0-9]+/g, " ").trim();
    const semanticKey = (value: string) => {
      const normalized = normalizeField(value);
      return semanticFields.find(field => field.aliases.some(alias => {
        const term = normalizeField(alias);
        return normalized === term || (term !== "name" && term !== "zip" && (" " + normalized + " ").includes(" " + term + " "));
      }))?.key;
    };
    const valuesBySemantic = new Map<string, string>();
    for (const [key, value] of Object.entries(proposedValues)) {
      const semantic = semanticKey(key);
      if (semantic && typeof value === "string" && value.trim() && !valuesBySemantic.has(semantic)) valuesBySemantic.set(semantic, value);
    }
    const assignments: Array<{ name: string; id: string; type: string; value: string; required: boolean }> = [];
    for (const actual of inspectedFields) {
      if (actual.disabled || actual.readOnly || actual.type === "hidden" || !actual.name && !actual.id) continue;
      const metadata = [actual.name, actual.id, actual.label, actual.placeholder, actual.autocomplete].filter(Boolean).join(" ");
      const exactHint = hints.find(hint => hint.name === actual.name || hint.name === actual.id || hint.id === actual.id);
      const hintedValueKey = exactHint?.valueKey || exactHint?.name || exactHint?.id;
      const semantic = semanticKey(metadata);
      const value = (hintedValueKey ? proposedValues[hintedValueKey] : undefined) || (semantic ? valuesBySemantic.get(semantic) : undefined) || "";
      if (actual.required && (!value.trim() || /^\[REVIEW/i.test(value))) {
        return { status: "manual_required" as const, errorCode: "REQUIRED_FIELD_EMPTY", message: "A required live form field has no complete approved value: " + (actual.label || actual.name || actual.id).slice(0, 100) };
      }
      if (value.trim()) assignments.push({ name: actual.name || "", id: actual.id || "", type: actual.type, value, required: actual.required });
    }
    const requiredMissing = inspectedFields.filter(field => field.required && !assignments.some(item => (item.name && item.name === field.name) || (item.id && item.id === field.id)));
    if (requiredMissing.length) return { status: "manual_required" as const, errorCode: "UNMAPPED_REQUIRED_FIELD", message: "The live form contains required fields not covered by the approved draft: " + requiredMissing.map(field => field.label || field.name || field.id).slice(0, 5).join(", ") };
    if (!assignments.length) return { status: "manual_required" as const, errorCode: "NO_MATCHING_FIELDS", message: "No approved values match the inspected live form fields." };

    const fillResult = await page.evaluate((items, approvedAction) => {
      const form = [...document.forms].find(candidate => (candidate.action || location.href) === approvedAction);
      if (!form) return { ok: false, failed: "approved-form" };
      const filled: string[] = [];
      for (const item of items) {
        const element = [...form.querySelectorAll("input,textarea,select")].find((candidate) => (item.name && (candidate as HTMLInputElement).name === item.name) || (item.id && (candidate as HTMLElement).id === item.id)) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | undefined;
        if (!element || element.disabled || ("readOnly" in element && element.readOnly)) return { ok: false, failed: item.name };
        if (element instanceof HTMLInputElement && !["text","email","tel","url","number","search","date","datetime-local","month","time"].includes(element.type.toLowerCase())) return { ok: false, failed: item.name || item.id };
        if (element instanceof HTMLSelectElement) {
          const option = [...element.options].find(option => option.value === item.value || option.textContent?.trim() === item.value);
          if (!option) return { ok: false, failed: item.name };
          element.value = option.value;
        } else {
          const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
          setter?.call(element, item.value);
        }
        element.dispatchEvent(new Event("input", { bubbles: true }));
        element.dispatchEvent(new Event("change", { bubbles: true }));
        filled.push(item.name);
      }
      return { ok: true, filled };
    }, assignments, job.formActionUrl);
    if (!fillResult.ok) return { status: "manual_required" as const, errorCode: "FIELD_FILL_FAILED", message: "A field could not be safely filled; no submit action was taken." };

    const beforeSubmitUrl = page.url();
    const hadConfirmationBeforeSubmit = /thank you|successfully submitted|submission (?:was )?received|message (?:has been )?(?:sent|received)|we have received your|we'll be in touch|we will be in touch|reference number/i.test(title + " " + bodyText);
    const navPromise = page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 12_000 }).catch(() => null);
    await page.evaluate((approvedAction) => {
      const form = [...document.forms].find(candidate => (candidate.action || location.href) === approvedAction);
      if (!form) throw new Error("Approved form disappeared before submit");
      const submitter = Array.from(form.elements).find(candidate => {
        const isSubmit = (candidate instanceof HTMLButtonElement && (candidate.type || "submit") === "submit") ||
          (candidate instanceof HTMLInputElement && ["submit","image"].includes(candidate.type.toLowerCase()));
        const action = "formAction" in candidate ? candidate.formAction : "";
        return isSubmit && (!action || action === approvedAction);
      }) as HTMLButtonElement | HTMLInputElement | undefined;
      // Some standards-compliant forms rely on Enter or a JavaScript submit listener and expose no submit button.
      // requestSubmit() still runs native validation and submit listeners without bypassing the form lifecycle.
      if (submitter) form.requestSubmit(submitter);
      else form.requestSubmit();
    }, job.formActionUrl);
    const navResponse = await navPromise;
    await new Promise(resolve => setTimeout(resolve, 1200));
    const finalUrl = page.url();
    const finalTitle = await page.title();
    const finalText = await page.evaluate(() => (document.body?.innerText || "").slice(0, 20_000));
    const finalHtml = await page.content();
    const visibleChallengeAfterSubmit = await page.evaluate(() => {
      const selectors = 'iframe[src*="recaptcha"],iframe[src*="hcaptcha"],iframe[src*="challenges.cloudflare.com"],[class*="cf-turnstile"],[id*="cf-challenge"]';
      return [...document.querySelectorAll(selectors)].some(element => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
      });
    });
    const challengeDetected = captchaPattern.test(finalUrl + " " + finalTitle + " " + finalText) || visibleChallengeAfterSubmit;
    if (challengeDetected) return await pauseForHuman("after_submit");
    const result = classifySubmissionResult({
      httpStatus: navResponse?.status() ?? httpStatus,
      finalUrl,
      title: finalTitle,
      bodyText: finalText
    });
    if (result.status === "submitted" && hadConfirmationBeforeSubmit && finalUrl === beforeSubmitUrl) {
      return { status: "attempted" as const, errorCode: "CONFIRMATION_UNCLEAR", message: "The confirmation could not be independently verified." };
    }
    return result;
  } catch (error) {
    return { status: "attempted" as const, errorCode: "BROWSER_EXECUTION_UNCLEAR", message: error instanceof Error ? error.message.slice(0, 240) : "Browser execution ended without a verified result." };
  } finally {
    if (!preserveBrowser) await browser.close().catch(() => undefined);
  }
}

export class SubmissionLock {
  private readonly state: DurableObjectState;
  constructor(state: DurableObjectState, _env: Env) { this.state = state; }
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const submissionId = url.searchParams.get("submissionId") || "";
    if (!/^[0-9a-f-]{36}$/i.test(submissionId)) return json({ error: "Invalid submission ID" }, 400);
    if (request.method === "GET" && url.pathname.endsWith("/result")) {
      const record = await this.state.storage.get<{ result: unknown; recordedAt: number }>("result:" + submissionId);
      const claim = await this.state.storage.get<{ claimed: boolean; claimedAt?: number }>("submission:" + submissionId);
      const session = await this.state.storage.get<{ sessionId: string; phase: "before_submit" | "after_submit"; workspaceId: string; draftSha256: string; updatedAt: number }>("session:" + submissionId);
      if (session) return json({ state: "waiting_human", phase: session.phase, updatedAt: session.updatedAt });
      if (record) return json({ state: "finished", ...record });
      if (claim?.claimed) return json({ state: "indeterminate", claimedAt: claim.claimedAt ?? null });
      return json({ state: "not_found" }, 404);
    }
    const isSessionRead = request.method === "GET" && url.pathname.endsWith("/session");
    if (request.method !== "POST" && !isSessionRead) return json({ error: "Method not allowed" }, 405);
    const body = request.method === "POST"
      ? await request.json().catch(() => null) as { submissionId?: string; result?: unknown; sessionId?: string; phase?: "before_submit" | "after_submit" } | null
      : null;
    if (request.method === "POST" && !body) return json({ error: "Invalid request body" }, 400);
    if (!isSessionRead && body?.submissionId !== submissionId) return json({ error: "Invalid submission identity" }, 400);
    if (url.pathname.endsWith("/result")) {
      const existing = await this.state.storage.get("result:" + submissionId);
      if (!existing) await this.state.storage.put("result:" + submissionId, { result: body!.result, recordedAt: Date.now() });
      return json({ stored: true });
    }
    if (url.pathname.endsWith("/session")) {
      if (request.method === "GET") {
        const session = await this.state.storage.get<{ sessionId: string; phase: "before_submit" | "after_submit"; workspaceId: string; draftSha256: string; updatedAt: number }>("session:" + submissionId);
        return session ? json(session) : json({ error: "Session not found" }, 404);
      }
      if (request.method === "POST") {
        const session = body! as { sessionId?: string; phase?: "before_submit" | "after_submit"; workspaceId?: string; draftSha256?: string };
        if (!session.sessionId || !["before_submit", "after_submit"].includes(session.phase || "") || !/^([0-9a-f-]{36})$/i.test(session.workspaceId || "") || !/^[0-9a-f]{64}$/i.test(session.draftSha256 || "")) return json({ error: "Invalid browser session" }, 400);
        await this.state.storage.put("session:" + submissionId, { sessionId: session.sessionId, phase: session.phase, workspaceId: session.workspaceId, draftSha256: session.draftSha256, updatedAt: Date.now() });
        return json({ stored: true });
      }
      return json({ error: "Method not allowed" }, 405);
    }
    if (url.pathname.endsWith("/clear-session")) {
      await this.state.storage.delete("session:" + submissionId);
      return json({ cleared: true });
    }
    const claimed = await claimOnce(this.state.storage, submissionId);
    return json({ claimed }, claimed ? 200 : 409);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const fixtureMatch = url.pathname.match(/^\/__test\/fixture\/([0-9a-f-]{36})$/i);
    const confirmationMatch = url.pathname.match(/^\/__test\/confirm\/([0-9a-f-]{36})$/i);

    // This disposable fixture is synthetic, stateless, and cannot proxy to an external site.
    if (env.STAGING_TEST_MODE === "true" && fixtureMatch) {
      if (request.method === "DELETE") return json({ cleaned: true, fixtureId: fixtureMatch[1] });
      if (request.method === "GET") {
        const action = new URL("/__test/confirm/" + fixtureMatch[1], url.origin).toString();
        return new Response(`<!doctype html><html><head><meta charset="utf-8"><title>Project Bezos Disposable Fixture</title></head><body>
          <main><h1>Disposable Project Bezos test form</h1>
          <form method="POST" action="${action}">
            <label>Name <input name="test_name" type="text" required></label>
            <label>Email <input name="test_email" type="email" required></label>
            <label>Message <textarea name="test_message" required></textarea></label>
            <button type="submit">Submit fixture</button>
          </form></main></body></html>`, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
      }
    }
    if (env.STAGING_TEST_MODE === "true" && confirmationMatch && request.method === "POST") {
      const values = await request.formData().catch(() => null);
      const validFixture =
        values?.get("test_name") === "Project Bezos Integration Test" &&
        values?.get("test_email") === "fixture@example.invalid" &&
        values?.get("test_message") === "Synthetic integration test only. Do not contact a real company.";
      if (!validFixture) return json({ error: "Fixture fields did not match the synthetic test payload." }, 400);
      return new Response("<!doctype html><html><head><title>Thank you</title></head><body><main><h1>Thank you</h1><p>Disposable test fixture submission received.</p></main></body></html>", {
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }
      });
    }

    if (request.method === "GET" && url.pathname === "/health") return json({ ok: true, service: "project-bezos-browser-worker", browserBinding: !!env.BROWSER });
    if (request.method !== "POST" || !["/jobs/submit", "/jobs/result", "/jobs/resume", "/jobs/inspect"].includes(url.pathname)) return json({ error: "Not found" }, 404);
    const raw = await request.text();
    const timestamp = request.headers.get("x-pb-timestamp") || "";
    const signature = request.headers.get("x-pb-signature") || "";
    if (!env.APP_HMAC_SECRET || !await verifySignature(env.APP_HMAC_SECRET, timestamp, raw, signature)) return json({ error: "Unauthorized" }, 401);
    let job: ApprovedJob | { submissionId: string } | { url: string };
    try { job = JSON.parse(raw) as ApprovedJob | { submissionId: string } | { url: string }; } catch { return json({ error: "Invalid job" }, 400); }
    if (!job || typeof job !== "object") return json({ error: "Invalid job" }, 400);
    if (url.pathname === "/jobs/inspect") {
      const inspectionRequest = job as { url?: string };
      if (!inspectionRequest.url || !isPublicHttpsUrl(inspectionRequest.url)) return json({ error: "A public HTTPS page URL is required." }, 400);
      if (!await hasPublicDns(new URL(inspectionRequest.url).hostname)) return json({ error: "The inspection host did not resolve to a public address." }, 422);
      return json(await inspectRenderedContactPage(env, inspectionRequest.url));
    }
    if (url.pathname === "/jobs/result") {
      const resultRequest = job as { submissionId?: string };
      if (!resultRequest.submissionId || !/^[0-9a-f-]{36}$/i.test(resultRequest.submissionId)) return json({ error: "Invalid submission ID" }, 400);
      const lock = env.SUBMISSION_LOCK.get(env.SUBMISSION_LOCK.idFromName(resultRequest.submissionId));
      const stored = await lock.fetch("https://submission-lock/result?submissionId=" + encodeURIComponent(resultRequest.submissionId));
      return new Response(await stored.text(), { status: stored.status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
    }
    const approvedJob = job as ApprovedJob;
    const invalid = validateApprovedJob(approvedJob);
    if (invalid) return json({ status: "manual_required", errorCode: "JOB_REJECTED", message: invalid }, 422);
    if (!await verifyDraftFingerprint(approvedJob)) return json({ status: "manual_required", errorCode: "DRAFT_HASH_MISMATCH", message: "The dispatched draft does not match its approved fingerprint." }, 422);
    if (!await hasPublicDns(new URL(approvedJob.formUrl).hostname)) return json({ status: "manual_required", errorCode: "DNS_NOT_PUBLIC", message: "The form host could not be confirmed as a public internet address." }, 422);
    const lockId = env.SUBMISSION_LOCK.idFromName(approvedJob.submissionId);
    const lock = env.SUBMISSION_LOCK.get(lockId);
    let session: { sessionId: string; phase: "before_submit" | "after_submit" } | null = null;
    if (url.pathname === "/jobs/resume") {
      const sessionResponse = await lock.fetch("https://submission-lock/session?submissionId=" + encodeURIComponent(approvedJob.submissionId));
      session = sessionResponse.ok ? await sessionResponse.json() as { sessionId: string; phase: "before_submit" | "after_submit" } : null;
      if (!session) return json({ status: "manual_required", errorCode: "BROWSER_SESSION_EXPIRED", message: "The browser session is no longer available. The bot will not create a new attempt or resubmit this form." }, 409);
    } else {
      const claim = await lock.fetch("https://submission-lock/claim?submissionId=" + encodeURIComponent(approvedJob.submissionId), { method: "POST", body: JSON.stringify({ submissionId: approvedJob.submissionId }) });
      if (claim.status === 409) return json({ status: "attempted", errorCode: "DUPLICATE_JOB", message: "This submission was already claimed; it will not be submitted again." }, 409);
      if (!claim.ok) return json({ status: "failed", errorCode: "LOCK_UNAVAILABLE", message: "Could not claim the submission safely." }, 503);
    }
    const result = await runApprovedSubmission(env, approvedJob, session?.sessionId, session?.phase);
    if (result.status === "captcha_required") {
      await lock.fetch("https://submission-lock/session?submissionId=" + encodeURIComponent(approvedJob.submissionId), {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId: result.sessionId, phase: result.resumePhase, workspaceId: approvedJob.workspaceId, draftSha256: approvedJob.draftSha256 })
      });
      const { sessionId: _sessionId, resumePhase: _resumePhase, ...publicResult } = result;
      return json({ ...publicResult, submissionId: approvedJob.submissionId });
    }
    await lock.fetch("https://submission-lock/clear-session?submissionId=" + encodeURIComponent(approvedJob.submissionId), {
      method: "POST", body: JSON.stringify({ submissionId: approvedJob.submissionId })
    });
    await lock.fetch("https://submission-lock/result?submissionId=" + encodeURIComponent(approvedJob.submissionId), {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ submissionId: approvedJob.submissionId, result })
    });
    return json({ ...result, submissionId: approvedJob.submissionId });
  }
};
