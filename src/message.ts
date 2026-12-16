// Building the outgoing messages: unsubscribe headers, footer, merge tags.
import type { Bindings } from "./env.ts";
import type { Settings } from "./settings.ts";
import { creditUrl, escapeHtml } from "./html.ts";

export const unsubUrl = (origin: string, token: string) => `${origin}/unsubscribe?t=${encodeURIComponent(token)}`;
export const confirmUrl = (origin: string, token: string) => `${origin}/confirm?t=${encodeURIComponent(token)}`;

// RFC 8058 one-click unsubscribe headers. Gmail and Yahoo require them for bulk senders.
export const listHeaders = (unsub: string): Record<string, string> => ({
  "List-Unsubscribe": `<${unsub}>`,
  "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
});

export function emailDocument(html: string): string {
  if (/<html[\s>]/i.test(html)) return html;
  return `<!doctype html><html><head><meta charset="utf-8"></head><body>${html}</body></html>`;
}

/** Why the reader gets this, an unsubscribe link, and the sender's postal address. */
export function complianceFooter(env: Bindings, s: Settings, unsub: string): string {
  const text = String(env.FOOTER_TEXT ?? "").trim() ||
    `You're receiving this email because you subscribed to ${s.fromName || "this newsletter"}.`;
  const label = String(env.UNSUBSCRIBE_LABEL ?? "").trim() || "Unsubscribe";
  return `<hr style="border:none;border-top:1px solid #ddd;margin:28px 0 12px">
    <p style="font-size:12px;line-height:1.6;color:#888">
      ${escapeHtml(text)}
      <a href="${escapeHtml(unsub)}" style="color:#888">${escapeHtml(label)}</a>${
        s.postalAddress ? `<br>${escapeHtml(s.postalAddress).replace(/\r?\n/g, "<br>")}` : ""}${
        s.showCredit ? `<br>Powered by <a href="${escapeHtml(creditUrl("email", "footer"))}" style="color:#888">Ownlist</a>` : ""}
    </p>`;
}

export function campaignMessage(
  env: Bindings, s: Settings, origin: string, subject: string, html: string,
  r: { email: string; name: string | null; unsub_token: string },
) {
  const unsub = unsubUrl(origin, r.unsub_token);
  // Names and addresses come from the public form, so they are escaped. Function replacers
  // keep "$" sequences in them literal.
  const body = html
    .replaceAll("{{unsubscribe_url}}", () => unsub)
    .replaceAll("{{email}}", () => escapeHtml(r.email))
    .replaceAll("{{name}}", () => escapeHtml(r.name || ""));
  return { to: r.email, subject, html: emailDocument(body + complianceFooter(env, s, unsub)), headers: listHeaders(unsub) };
}
