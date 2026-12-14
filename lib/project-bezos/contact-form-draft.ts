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
  const services = profile.services?.trim() || "[ADD ONLY THE MARINE SERVICES YOU CAN DELIVER OR ARRANGE]";
  const area = profile.operatingArea?.trim() || "[ADD VERIFIED OPERATING LOCATIONS]";
  const notes = profile.capabilityNotes?.trim();
  const email = profile.email?.trim() || "[YOUR BUSINESS EMAIL]";
  const phone = profile.phone?.trim() || "[YOUR BUSINESS PHONE]";
  const subject = "Marine services enquiry and supplier registration — " + company;
  const message = [
    "Hello " + company + " Procurement / Marine Operations Team,",
    "",
    "I am contacting you on behalf of " + business + " to enquire about your supplier registration process and potential opportunities to support your marine operations.",
    "",
    "Services we can discuss: " + services + ".",
    "Operating coverage: " + area + ".",
    ...(notes ? ["Additional verified capability details: " + notes + "."] : []),
    "",
    "Could you please direct us to the appropriate procurement or vendor-registration contact and advise how prospective marine service providers can be considered for upcoming requirements?",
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
      services,
      operating_area: area,
      capability_notes: notes || ""
    }
  };
}
