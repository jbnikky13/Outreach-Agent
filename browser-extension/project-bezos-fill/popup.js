const baseInput = document.getElementById("appBase");
const tokenInput = document.getElementById("token");
const statusNode = document.getElementById("status");
const fillButton = document.getElementById("fill");

chrome.storage.local.get(["appBase"], value => { if (value.appBase) baseInput.value = value.appBase; });
fillButton.addEventListener("click", async () => {
  fillButton.disabled = true;
  statusNode.textContent = "Checking the approved version…";
  try {
    const base = new URL(baseInput.value.trim());
    if (base.protocol !== "https:") throw new Error("Project Bezos app URL must use HTTPS.");
    const parts = tokenInput.value.trim().split(".");
    if (parts.length !== 2 || !/^[0-9a-f-]{36}$/i.test(parts[0]) || parts[1].length < 32) throw new Error("Paste the full Application ID + one-time token from Project Bezos.");
    const permission = await chrome.permissions.request({ origins: [base.origin + "/*"] });
    if (!permission) throw new Error("Permission to contact your Project Bezos app was not granted.");
    await chrome.storage.local.set({ appBase: base.origin });
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !tab.url) throw new Error("No active application form tab was found.");
    const response = await fetch(base.origin + "/api/telegram/job-applications/" + parts[0] + "/form-assist", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "redeem", token: parts[1], currentUrl: tab.url }), cache: "no-store"
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "The one-time token could not be redeemed.");
    const result = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: fillApprovedFields, args: [payload] });
    const summary = result?.[0]?.result;
    statusNode.textContent = summary
      ? "FORM REVIEW\nFilled: " + summary.filled + "\nMissing/manual: " + summary.manual.length + "\nUncertain: " + summary.uncertain.length + "\nSkipped for safety: " + summary.skipped +
        "\n\nFilled fields:\n" + (summary.filledFields.join("\n") || "None") + "\n\nManual review required:\n" + (summary.manual.join("\n") || "None") +
        "\n\nUncertain matches (not filled):\n" + (summary.uncertain.join("\n") || "None") + "\n\nSkipped fields:\n" + (summary.skippedFields.join("\n") || "None") + "\n\n" + summary.note
      : "Token redeemed. No supported fields were filled.";
    tokenInput.value = "";
  } catch (error) {
    statusNode.textContent = error instanceof Error ? error.message : "Form filling failed.";
  } finally { fillButton.disabled = false; }
});

function fillApprovedFields(payload) {
  const candidate = payload.candidate || {}, draft = payload.draft || {};
  const fields = {
    full_name: candidate.full_name, email: candidate.email, phone: candidate.phone, location: candidate.location,
    professional_title: candidate.professional_title, professional_summary: candidate.professional_summary,
    skills: Array.isArray(candidate.skills) ? candidate.skills.join(", ") : "",
    certifications: Array.isArray(candidate.certifications) ? candidate.certifications.join(", ") : "",
    education: Array.isArray(candidate.education) ? candidate.education.map(item => Object.values(item || {}).filter(v => typeof v === "string").join(" — ")).join("; ") : "",
    work_history: Array.isArray(candidate.work_history) ? candidate.work_history.map(item => Object.values(item || {}).filter(v => typeof v === "string").join(" — ")).join("; ") : "",
    portfolio_url: candidate.portfolio_url, linkedin_url: candidate.linkedin_url, github_url: candidate.github_url,
    cover_letter: draft.coverLetter, email_subject: draft.emailSubject, email_body: draft.emailBody
  };
  const forbidden = /password|captcha|security|consent|agree|terms|privacy|certif|attest|authorize|authorization|visa|sponsor|citizen|nationality|gender|race|ethnic|disab|veteran|birth|dob|social.?security|ssn|salary|expected.?pay|criminal|background|upload|resume|cv|file|work.?permit|eligib|right.?to.?work/i;
  const normalize = value => String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const tokens = value => normalize(value).split(/\s+/).filter(word => word.length > 2 && !["your","what","tell","about","please","enter","provide","application","candidate"].includes(word));
  const controls = [...document.querySelectorAll("input,textarea,select")];
  let filled = 0, skipped = 0;
  const filledFields = [], manual = [], uncertain = [], skippedFields = [];
  const usedAnswers = new Set();
  const aliases = [
    [/^(name|full name|first and last name|legal name)$/, "full_name"],
    [/^(email|email address|contact email)$/, "email"],
    [/^(phone|phone number|mobile|mobile number)$/, "phone"],
    [/^(location|city|current location|address)$/, "location"],
    [/^(professional title|job title|current title)$/, "professional_title"],
    [/^(professional summary|profile summary|about you)$/, "professional_summary"],
    [/^(portfolio|portfolio url|website)$/, "portfolio_url"],
    [/^(linkedin|linkedin url|linkedin profile)$/, "linkedin_url"],
    [/^(github|github url|github profile)$/, "github_url"]
  ];
  const answerCandidates = Array.isArray(draft.formAnswers) ? draft.formAnswers : [];
  for (const control of controls) {
    const label = control.labels ? [...control.labels].map(item => item.innerText || item.textContent || "").join(" ") : "";
    const raw = [label, control.getAttribute("aria-label"), control.placeholder, control.name, control.id].filter(Boolean).join(" / ");
    const type = (control.type || control.tagName || "").toLowerCase();
    if (control.disabled || control.readOnly || ["hidden","file","checkbox","radio","submit","button","reset","image","password"].includes(type)) {
      if (raw) manual.push(raw + " (manual/sensitive control)");
      continue;
    }
    if (!["text","email","tel","url","textarea","select-one","select"].includes(type)) continue;
    const descriptor = normalize([label, control.getAttribute("aria-label"), control.placeholder, control.name, control.id, control.autocomplete].join(" "));
    if (!descriptor || forbidden.test(descriptor)) {
      skipped++; if (raw) skippedFields.push(raw + " (safety restricted)"); continue;
    }
    const exactParts = [label, control.getAttribute("aria-label"), control.name, control.id, control.autocomplete].filter(Boolean).map(normalize);
    let value = "", matchedKey = "";
    const auto = normalize(control.autocomplete);
    const autoMap = { name:"full_name", "given-name":"full_name", email:"email", tel:"phone", "address-level2":"location", url:"portfolio_url" };
    if (autoMap[auto] && fields[autoMap[auto]]) { matchedKey = autoMap[auto]; value = String(fields[matchedKey]); }
    if (!value) {
      const exact = aliases.filter(([pattern]) => exactParts.some(part => pattern.test(part)));
      if (exact.length === 1) { matchedKey = exact[0][1]; value = String(fields[matchedKey] || ""); }
    }
    if (!value) {
      const keyMatches = Object.entries(fields).filter(([key, item]) => item && tokens(key.replace(/_/g," ")).length >= 1 &&
        exactParts.includes(normalize(key.replace(/_/g," "))));
      if (keyMatches.length === 1) { matchedKey = keyMatches[0][0]; value = String(keyMatches[0][1]); }
    }
    if (!value && /cover letter|letter of interest|why are you applying|application message/.test(descriptor)) value = String(draft.coverLetter || "");
    if (!value && /email subject/.test(descriptor)) value = String(draft.emailSubject || "");
    if (!value && /email body|message to recruiter|application email/.test(descriptor)) value = String(draft.emailBody || "");
    if (!value && answerCandidates.length) {
      const fieldTokens = new Set(tokens(descriptor));
      const scored = answerCandidates.map((item,index) => {
        const questionTokens = [...new Set(tokens(item?.question))];
        const overlap = questionTokens.filter(word => fieldTokens.has(word)).length;
        return { item,index,score: questionTokens.length ? overlap / questionTokens.length : 0,overlap };
      }).filter(item => !usedAnswers.has(item.index) && item.item?.answer && item.item.answer !== "NEEDS USER INPUT");
      scored.sort((a,b) => b.score-a.score);
      if (scored[0]?.score >= 0.75 && scored[0].overlap >= 2 && (!scored[1] || scored[0].score - scored[1].score >= 0.25)) {
        usedAnswers.add(scored[0].index); value = String(scored[0].item.answer);
      } else if (scored[0]?.score >= 0.4) {
        uncertain.push(raw || descriptor);
      }
    }
    if (!value || /needs user input|not provided|unknown/i.test(value)) {
      skipped++; if (!uncertain.some(item => item === (raw || descriptor))) manual.push(raw || descriptor); continue;
    }
    if (type === "select-one" || type === "select") {
      const options = [...control.options].filter(item => normalize(item.text) === normalize(value));
      if (options.length !== 1) { skipped++; manual.push((raw || descriptor) + " (no unique exact option; choose manually)"); continue; }
      control.value = options[0].value;
    } else {
      const proto = control.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setter) setter.call(control, value); else control.value = value;
    }
    control.dispatchEvent(new Event("input", { bubbles: true }));
    control.dispatchEvent(new Event("change", { bubbles: true }));
    filled++; filledFields.push(raw || descriptor);
  }
  return {
    filled, skipped, manual, uncertain, filledFields, skippedFields,
    note: "No submit button was clicked. Uncertain matches were left untouched. Review every filled value, complete manual fields, and submit only on the employer's website."
  };
}
