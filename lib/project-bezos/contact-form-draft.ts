export type MarineContactProfile = {
  businessName?: string;
  contactName?: string;
  email?: string;
  phone?: string;
  services?: string;
  operatingArea?: string;
  capabilityNotes?: string;
};

export function buildMarineContactDraft(companyName: string, profile: MarineContactProfile) {
  const company = companyName.trim() || "[COMPANY NAME]";
  const business = profile.businessName?.trim() || "[YOUR BUSINESS NAME]";
  const contact = profile.contactName?.trim() || "[YOUR NAME]";
  const products = profile.services?.trim() || "[ADD ONLY THE PRODUCTS OR SERVICES YOUR BUSINESS CAN SUPPLY]";
  const area = profile.operatingArea?.trim() || "[ADD VERIFIED OPERATING LOCATIONS]";
  const notes = profile.capabilityNotes?.trim();
  const email = profile.email?.trim() || "[YOUR BUSINESS EMAIL]";
  const phone = profile.phone?.trim() || "[YOUR BUSINESS PHONE]";
  const subject = "Business enquiry and supplier registration — " + company;
  const message = [
    "Hello " + company + " Procurement / Supplier Relations Team,",
    "",
    "I am contacting you on behalf of " + business + " to enquire about your supplier onboarding process and potential opportunities to supply your organisation.",
    "",
    "Products and services we can discuss: " + products + ".",
    "Operating coverage: " + area + ".",
    ...(notes ? ["Additional verified business capabilities: " + notes + "."] : []),
    "",
    "Could you please direct us to the appropriate procurement or vendor-registration process and advise how prospective suppliers can be considered for current or future requirements?",
    "",
    "Kind regards,",
    contact,
    business,
    email,
    phone
  ].join("\n");
  return {
    subject,
    message,
    values: {
      full_name: contact,
      business_name: business,
      email,
      phone,
      subject,
      message,
      products_services: products,
      operating_area: area,
      capability_notes: notes || ""
    }
  };
}
