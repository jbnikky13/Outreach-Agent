import { redirect } from "next/navigation";

/** Legacy mailbox-connection entry point now routes to the mail-optional Project Bezos workspace. */
export default function MailboxesPage() {
  redirect("/mini-app/project-bezos");
}
