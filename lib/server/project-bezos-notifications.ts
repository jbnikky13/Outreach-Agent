export async function notifyApplicationReview(input: {
  supabase: any;
  workspaceId: string;
  userId: string;
  applicationId: string;
  versionId: string;
  versionHash: string;
  title: string;
  company: string;
  score: number;
  sourceUrl: string;
}): Promise<boolean> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const appBase = process.env.APP_BASE_URL?.trim();
  if (!token || !appBase) {
    console.error("Project Bezos Telegram notification skipped: bot token or app base URL is not configured.");
    return false;
  }
  const { data: account, error } = await input.supabase
    .from("telegram_accounts")
    .select("telegram_chat_id")
    .eq("workspace_id", input.workspaceId)
    .eq("user_id", input.userId)
    .maybeSingle();
  if (error || !account?.telegram_chat_id) {
    console.warn("Project Bezos Telegram notification skipped: no linked chat for application owner.");
    return false;
  }
  const reviewUrl = new URL("/mini-app/project-bezos/applications?id=" + encodeURIComponent(input.applicationId), appBase).toString();
  const hashPrefix = input.versionHash.slice(0, 12);
  const keyboard = {
    inline_keyboard: [
      [{ text: "Review / edit draft", web_app: { url: reviewUrl } }],
      [{ text: "Request edits", callback_data: "pba:e:" + input.applicationId + ":" + hashPrefix }],
      [
        { text: "Approve this version", callback_data: "pba:a:" + input.applicationId + ":" + hashPrefix },
        { text: "Reject", callback_data: "pba:r:" + input.applicationId + ":" + hashPrefix }
      ]
    ]
  };
  const message = [
    "PROJECT BEZOS · APPLICATION READY FOR REVIEW",
    input.title + " — " + input.company,
    "Preference match: " + input.score + "/100",
    "Draft version: " + input.versionId,
    "Source: " + input.sourceUrl,
    "",
    "Review the complete cover letter and form answers before approving. Approval applies only to this exact version. Any edit creates a new version and cancels this approval.",
    "No application has been submitted."
  ].join("\n");
  const response = await fetch("https://api.telegram.org/bot" + token + "/sendMessage", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      chat_id: account.telegram_chat_id,
      text: message,
      disable_web_page_preview: true,
      reply_markup: keyboard
    }),
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) {
    console.error("Project Bezos Telegram notification failed", response.status);
    return false;
  }
  return true;
}
