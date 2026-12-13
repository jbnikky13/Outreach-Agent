# Project Bezos Form Fill Assistant

This is an optional Chrome/Edge Manifest V3 extension for the Project Bezos workflow.

## What it does
- Requests permission to contact your configured Project Bezos HTTPS app.
- Accepts the Application ID plus a one-time token generated after the exact draft version is approved.
- Redeems that token once (15-minute expiry) and confirms the current tab is on the employer origin you verified.
- Fills supported visible text, email, phone, URL, textarea and matching select controls from the approved candidate/application snapshot.

## What it does not do
- It never clicks Submit or sends an application.
- It does not upload CVs or other files.
- It does not interact with checkboxes, radio buttons, passwords, CAPTCHA, MFA, consent/legal attestations, visa/sponsorship declarations, salary expectations, demographic or other sensitive fields.
- It does not bypass bot detection, access controls, or unsupported widgets.
- It does not access mailboxes or send email.

## Install in Chrome or Edge (desktop)
1. Download/clone this repository branch.
2. Open `chrome://extensions` (Chrome) or `edge://extensions`.
3. Enable Developer mode.
4. Choose **Load unpacked** and select the `browser-extension/project-bezos-fill` folder.
5. Open the employer's official application form in another tab.
6. In Project Bezos, open the reviewed application, record the employer's official vacancy URL, approve the exact draft version, then prepare a one-time form-fill token for the employer's application URL.
7. Open the extension popup. Enter your deployed Project Bezos app URL and paste the Application ID plus token.
8. Click **Fill supported fields on this tab**, grant the requested app-origin permission, then inspect every field. Complete skipped fields manually and submit on the employer website yourself.

## Phone users
The Chrome extension is not supported by iPhone Safari. Use the form-answer editor in the Project Bezos Mini App and copy/paste answers manually on iPhone. A compatible Android browser may support desktop-style extensions, but this is not guaranteed.

## Token safety
- Treat the token like a password. Do not paste it into chats or share it.
- It is stored only in the popup input until used; the app stores only its SHA-256 hash.
- It expires after 15 minutes and can be redeemed once.
- A changed or superseded draft cannot be used to create a new handoff without approval again.
