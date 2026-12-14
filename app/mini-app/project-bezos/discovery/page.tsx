import { redirect } from "next/navigation";

/** Route the old discovery path into the marine contract intelligence workspace. */
export default function DiscoveryRedirectPage() {
  redirect("/mini-app/project-bezos");
}
