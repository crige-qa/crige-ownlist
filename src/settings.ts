import type { Bindings } from "./env.ts";

export const EMAIL_RE = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

export type Settings = {
  resendApiKey: string;
  fromName: string;
  fromEmail: string;
  postalAddress: string;
  privacyUrl: string;
  notifyEmail: string;
  doubleOptIn: boolean;
  showCredit: boolean;
};

const off = (v: string) => v.trim().toLowerCase() === "false";

export async function loadSettings(env: Bindings): Promise<Settings> {
  const { results } = await env.DB.prepare(`SELECT key, value FROM settings`).all<{ key: string; value: string }>();
  const saved = new Map(results.map((r) => [r.key, r.value]));
  const get = (key: string, fallback?: string) => (saved.get(key) ?? String(fallback ?? "")).trim();
  return {
    resendApiKey: get("resend_api_key"),
    fromName: get("from_name", env.FROM_NAME),
    fromEmail: get("from_email", env.FROM_EMAIL),
    postalAddress: get("postal_address", env.SENDER_ADDRESS),
    privacyUrl: get("privacy_url", env.PRIVACY_URL),
    notifyEmail: get("notify_email", env.NOTIFY_EMAIL),
    doubleOptIn: !off(get("double_opt_in", env.DOUBLE_OPT_IN)),
    showCredit: !off(get("show_credit", env.SHOW_CREDIT)),
  };
}

/** What the browser may see. The API key itself never leaves the server. */
export function publicSettings(s: Settings) {
  const { resendApiKey, ...rest } = s;
  return {
    ...rest,
    apiKey: {
      set: Boolean(resendApiKey),
      last4: resendApiKey.length >= 12 ? resendApiKey.slice(-4) : "",
    },
  };
}

/** Validate and store the settings form. Returns a plain-English problem, or null. */
export async function saveSettings(env: Bindings, p: Record<string, unknown>): Promise<string | null> {
  const text = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);
  const values: Record<string, string> = {
    from_name: text(p.fromName, 100).replace(/[\r\n<>"]/g, ""),
    from_email: text(p.fromEmail, 254),
    postal_address: text(p.postalAddress, 500),
    privacy_url: text(p.privacyUrl, 500),
    notify_email: text(p.notifyEmail, 254),
    double_opt_in: p.doubleOptIn === false ? "false" : "true",
    show_credit: p.showCredit === false ? "false" : "true",
  };
  if (values.from_email && !EMAIL_RE.test(values.from_email)) return "The from email address is not valid.";
  if (values.notify_email && !EMAIL_RE.test(values.notify_email)) return "The notification email address is not valid.";
  if (values.privacy_url && !/^https?:\/\/\S+$/i.test(values.privacy_url)) return "The privacy policy link must start with https://";

  // A blank key field means "keep the saved key".
  const key = text(p.resendApiKey, 300);
  if (key) {
    if (!/^[\x21-\x7e]+$/.test(key)) return "The API key contains spaces or unusual characters.";
    values.resend_api_key = key;
  }

  const stmts = Object.entries(values).map(([k, v]) =>
    env.DB.prepare(
      `INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).bind(k, v));
  if (p.removeApiKey === true && !key) stmts.push(env.DB.prepare(`DELETE FROM settings WHERE key = 'resend_api_key'`));
  await env.DB.batch(stmts);
  return null;
}

export const canSendEmail = (s: Settings) => Boolean(s.resendApiKey && s.fromEmail);

/** Why a campaign cannot go out yet, or null when it can. */
export function campaignBlocker(s: Settings): string | null {
  if (!s.resendApiKey) return "Add your Resend API key in Settings first.";
  if (!s.fromEmail) return "Add a from email address in Settings first.";
  if (!s.postalAddress) return "Add your postal address in Settings first. Every campaign must show it.";
  return null;
}
