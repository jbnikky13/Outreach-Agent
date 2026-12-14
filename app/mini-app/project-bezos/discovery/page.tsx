import { redirect } from "next/navigation";

/** Legacy business-discovery URL now leads to Project Bezos job applications. */
export default function DiscoveryRedirectPage() {
  redirect("/mini-app/project-bezos/applications");
}
