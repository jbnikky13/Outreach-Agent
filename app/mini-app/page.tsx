import { redirect } from "next/navigation";

/** Legacy Telegram entry point: send every old Mini App link to Project Bezos. */
export default function MiniAppEntryPage() {
  redirect("/mini-app/project-bezos");
}
