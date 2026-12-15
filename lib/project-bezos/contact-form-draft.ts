export type MarineContactProfile = {
  businessName?: string;
  contactName?: string;
  country?: string;
  streetAddress?: string;
  city?: string;
  state?: string;
  zipCode?: string;
  email?: string;
  phone?: string;
  inquiryMessage?: string;
  services?: string;
  operatingArea?: string;
  capabilityNotes?: string;
};

export const DEFAULT_CONTACT_INQUIRY =
  "Hello,\nWe would love to procure your services for an upcoming project.\n\nCould you share your current availability and general pricing, or let us know a good time for a quick introductory call?";

export function buildMarineContactDraft(_companyName: string, profile: MarineContactProfile) {
  const value = (input: string | undefined) => input?.trim() || "";
  const values = {
    country: value(profile.country),
    full_name: value(profile.contactName),
    organization: value(profile.businessName),
    street_address: value(profile.streetAddress),
    city: value(profile.city),
    state: value(profile.state),
    zip_code: value(profile.zipCode),
    phone: value(profile.phone),
    email: value(profile.email),
    message: value(profile.inquiryMessage) || DEFAULT_CONTACT_INQUIRY
  };
  return { subject: "Upcoming project enquiry", message: values.message, values };
}
