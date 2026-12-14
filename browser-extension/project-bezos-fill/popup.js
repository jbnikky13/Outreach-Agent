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
    if (parts.length !== 2 || !/^[0-9a-f-]{36}$/i.test(parts[0]) || parts[1].length < 32) {
      throw new Error("Paste the full Application ID + one-time token from Project Bezos.");
    }
    const appId = parts[0], token = parts[1];
    const originPattern = base.origin + "/*";
    const permission = await chrome.permissions.request({ origins: [originPattern] });
    if (!permission) throw new Error("Permission to contact your Project Bezos app was not granted.");
    await chrome.storage.local.set({ appBase: base.origin });
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !tab.url) throw new Error("No active application form tab was found.");
    const response = await fetch(base.origin + "/api/telegram/job-applications/" + appId + "/form-assist", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "redeem", token, currentUrl: tab.url }),
      cache: "no-store"
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "The one-time token could not be redeemed.");
    const result = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: fillApprovedFields,
      args: [payload]
    });
    const summary = result?.[0]?.result;
    statusNode.textContent = summary
      ? "FORM REVIEW\nFilled: " + summary.filled + "\nMissing/manual: " + summary.manual.length + "\nSkipped for safety: " + summary.skipped + "\n\nFilled fields:\n" + (summary.filledFields.join("\n") || "None") + "\n\nManual review required:\n" + (summary.manual.join("\n") || "None") + "\n\nSkipped fields:\n" + (summary.skippedFields.join("\n") || "None") + "\n\n" + summary.note
      : "Token redeemed. No supported fields were filled.";
    tokenInput.value = "";
  } catch (error) {
    statusNode.textContent = error instanceof Error ? error.message : "Form filling failed.";
  } finally {
    fillButton.disabled = false;
  }
});

function fillApprovedFields(payload) {
  const candidate = payload.candidate || {};
  const draft = payload.draft || {};
  const fields = {
    full_name: candidate.full_name,
    email: candidate.email,
    phone: candidate.phone,
    location: candidate.location,
    professional_title: candidate.professional_title,
    professional_summary: candidate.professional_summary,
    skills: Array.isArray(candidate.skills) ? candidate.skills.join(", ") : "",
    certifications: Array.isArray(candidate.certifications) ? candidate.certifications.join(", ") : "",
    education: Array.isArray(candidate.education) ? candidate.education.map(item => Object.values(item || {}).filter(v => typeof v === "string").join(" — ")).join("; ") : "",
    work_history: Array.isArray(candidate.work_history) ? candidate.work_history.map(item => Object.values(item || {}).filter(v => typeof v === "string").join(" — ")).join("; ") : "",
    portfolio_url: candidate.portfolio_url,
    linkedin_url: candidate.linkedin_url,
    github_url: candidate.github_url,
    cover_letter: draft.coverLetter,
    coverletter: draft.coverLetter,
    email_subject: draft.emailSubject,
    email_body: draft.emailBody
  };
  const forbidden = /password|captcha|security|consent|agree|terms|privacy|certif|attest|authorize|authorization|visa|sponsor|citizen|nationality|gender|race|ethnic|disab|veteran|birth|dob|social.?security|ssn|salary|expected.?pay|criminal|background|upload|resume|cv|file/i;
  const normalize = value => String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const controls = [...document.querySelectorAll("input,textarea,select")];
  let filled = 0, skipped = 0;
  const filledFields = [], manual = [], skippedFields = [];
  const usedAnswers = new Set();
  for (const control of controls) {
    const label = control.labels ? [...control.labels].map(item => item.innerText).join(" ") : "";
    const rawDescriptor = [label, control.getAttribute("aria-label"), control.placeholder, control.name, control.id].filter(Boolean).join(" / ");
    if (control.disabled || control.readOnly || control.type === "hidden" || control.type === "file" ||
        ["checkbox","radio","submit","button","reset","image","password"].includes((control.type || "").toLowerCase())) {
      if (rawDescriptor) manual.push(rawDescriptor + " (manual/sensitive control)");
      continue;
    }
    const type = (control.type || control.tagName).toLowerCase();
    if (!["text","email","tel","url","textarea","select-one","select"].includes(type)) continue;
    const descriptor = normalize([label, control.getAttribute("aria-label"), control.placeholder, control.name, control.id, control.autocomplete].join(" "));
    if (!descriptor || forbidden.test(descriptor)) { skipped++; if(rawDescriptor) skippedFields.push(rawDescriptor + " (safety restricted)"); continue; }

    let value = "";
    if (/cover letter|letter of interest|why are you applying|application message/.test(descriptor)) value = draft.coverLetter || "";
    else if (/email subject/.test(descriptor)) value = draft.emailSubject || "";
    else if (/email body|message to recruiter|application email/.test(descriptor)) value = draft.emailBody || "";
    else {
      const direct = Object.entries(fields).find(([key, item]) => item && (descriptor.includes(normalize(key).replace(/_/g, " ")) || descriptor.includes(normalize(key))));
      if (direct) value = String(direct[1]);
    }
    if (!value && Array.isArray(draft.formAnswers)) {
      const answer = draft.formAnswers.find((item, index) => !usedAnswers.has(index) && item?.answer &&
        item.answer !== "NEEDS USER INPUT" && normalize(item.question).split(" ").filter(word => word.length > 3).some(word => descriptor.includes(word)));
      if (answer) {
        const index = draft.formAnswers.indexOf(answer);
        usedAnswers.add(index);
        value = String(answer.answer);
      }
    }
    if (!value || /needs user input|not provided|unknown/i.test(value)) { skipped++; manual.push(rawDescriptor || descriptor); continue; }

    if (type === "select-one" || type === "select") {
      const option = [...control.options].find(item => normalize(item.text) === normalize(value) ||
        normalize(item.text).includes(normalize(value)) || normalize(value).includes(normalize(item.text)));
      if (!option) { skipped++; manual.push(rawDescriptor + " (no matching option)"); continue; }
      control.value = option.value;
    } else {
      const proto = control.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setter) setter.call(control, value); else control.value = value;
    }
    control.dispatchEvent(new Event("input", { bubbles: true }));
    control.dispatchEvent(new Event("change", { bubbles: true }));
    filled++;
    filledFields.push(rawDescriptor || descriptor);
  }
  return {
    filled, skipped, manual, filledFields, skippedFields,
    note: "No submit button was clicked. Review every filled value, complete manual fields, and submit using the employer's own form."
  };
}
