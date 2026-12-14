# Non-submitting form-fill QA

1. Serve or open `non-submitting-employer-form.html` on an HTTPS test origin you control (the production form-assist endpoint intentionally rejects localhost/private origins).
2. Use a dedicated test Project Bezos workspace and synthetic candidate profile only.
3. Create a synthetic job/application with an approved draft and verified test-origin URL.
4. Generate and redeem the one-time token from that test application.
5. Confirm ordinary text/email/phone/textarea fields are populated.
6. Confirm work-authorization, consent, checkbox and file-upload fields are reported for manual review or skipped.
7. Confirm the extension never clicks Submit. Clicking the fixture's test button only displays a local blocked message.
8. Confirm the token cannot be redeemed a second time.

Never use a real employer application, real candidate documents, or production candidate data for this test.
