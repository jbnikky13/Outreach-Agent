import { redirect } from "next/navigation";

/** The former job-application workflow is retired in favour of marine contracts. */
export default function ApplicationsRedirectPage() {
  redirect("/mini-app/project-bezos");
}
