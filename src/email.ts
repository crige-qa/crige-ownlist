// Email delivery through Resend, with the site owner's own API key.
import type { Settings } from "./settings.ts";

export type OutgoingEmail = { to: string; subject: string; html: string; headers?: Record<string, string> };

export type SendResult =
  | { ok: true }
  | {
      ok: false;
      /**
       * config: the key or sender is refused (nothing was sent, fix Settings).
       * busy: rate or quota limit (nothing was sent, try later).
       * unknown: network or server error (it may or may not have been accepted).
       * duplicate: this Idempotency-Key was already used.
       * rejected: the provider refuses this message.
       */
      kind: "config" | "busy" | "unknown" | "duplicate" | "rejected";
      message: string;
    };

const payload = (s: Settings, m: OutgoingEmail) => ({
  from: s.fromName ? `"${s.fromName}" <${s.fromEmail}>` : s.fromEmail,
  to: [m.to],
  subject: m.subject.replace(/[\r\n]+/g, " "),
  html: m.html,
  ...(m.headers ? { headers: m.headers } : {}),
});

async function post(s: Settings, path: "/emails" | "/emails/batch", body: unknown, idempotencyKey?: string): Promise<SendResult> {
  let res: Response;
  try {
    res = await fetch(`https://api.resend.com${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${s.resendApiKey}`,
        "content-type": "application/json",
        ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    return { ok: false, kind: "unknown", message: "Resend could not be reached." };
  }
  if (res.ok) return { ok: true };
  const err = (await res.json().catch(() => ({}))) as { name?: string; message?: string };
  const name = String(err.name ?? "");
  const message = `Resend said (${res.status}): ${String(err.message ?? "no details").slice(0, 300)}`
    .replaceAll(s.resendApiKey, "[key]");
  if (res.status === 401 || res.status === 403 || name === "invalid_from_address") return { ok: false, kind: "config", message };
  if (res.status === 429) return { ok: false, kind: "busy", message };
  if (res.status === 409) return { ok: false, kind: name === "invalid_idempotent_request" ? "duplicate" : "unknown", message };
  if (res.status >= 500) return { ok: false, kind: "unknown", message };
  return { ok: false, kind: "rejected", message };
}

export const sendEmail = (s: Settings, m: OutgoingEmail, idempotencyKey?: string) =>
  post(s, "/emails", payload(s, m), idempotencyKey);

/** Up to 100 messages in one call. Resend accepts or refuses the batch as a whole. */
export const sendEmailBatch = (s: Settings, list: OutgoingEmail[], idempotencyKey: string) =>
  post(s, "/emails/batch", list.map((m) => payload(s, m)), idempotencyKey);
