import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import type { Bindings } from "./env.ts";
import { crigeIdentity, type Identity } from "./crige-signin.ts";
import { sendEmail } from "./email.ts";
import { signupPage, embedPage, messagePage, unsubscribePage, plainPage, creditUrl, escapeHtml } from "./html.ts";
import { adminPage } from "./admin-page.ts";
import { EXTRA_FIELDS } from "./fields.ts";
import { campaignMessage, confirmUrl, emailDocument, listHeaders, unsubUrl } from "./message.ts";
import { activeCampaignId, enqueueCampaign, progress, sendNextBatch } from "./queue.ts";
import {
  EMAIL_RE, campaignBlocker, canSendEmail, loadSettings, publicSettings, saveSettings, type Settings,
} from "./settings.ts";

type App = { Bindings: Bindings; Variables: { who: Identity } };
const app = new Hono<App>();

const SIGNUPS_PER_HOUR = 10;
const credit = (s: Settings, content: string) => (s.showCredit ? creditUrl("page", content) : undefined);

app.get("/api/health", (c) => c.json({ ok: true }));

// ------------------------------------------------------------------ admin guard

async function requireCrige(c: Context<App>, next: () => Promise<void>): Promise<Response | void> {
  const isApi = c.req.path.startsWith("/api/");
  const refuse = (status: 401 | 403 | 503, title: string, message: string) =>
    isApi ? c.json({ ok: false, error: message }, status) : c.html(plainPage(title, message), status);

  c.header("Cache-Control", "no-store");
  if (!(c.env.CRIGE_APP_ID ?? "").trim()) {
    return refuse(503, "Not set up yet", "This app has not been set up by Crige yet");
  }
  const who = await crigeIdentity(c.req.raw, c.env.CRIGE_APP_ID, c.env.DEV_LOCAL_JWKS);
  if (!who) return refuse(401, "Please sign in", "Sign in with Crige to use this page, then reload it.");

  // The sign-in travels with the browser, so changes must come from our own page.
  if (c.req.method !== "GET" && c.req.method !== "HEAD") {
    const site = c.req.header("sec-fetch-site");
    const json = (c.req.header("content-type") ?? "").toLowerCase().startsWith("application/json");
    if (!json || (site && site !== "same-origin")) return refuse(403, "Not allowed", "This request did not come from the admin page.");
  }
  c.set("who", who);
  await next();
}
app.use("/admin/*", requireCrige);
app.use("/api/admin/*", requireCrige);

// ------------------------------------------------------------------ public

// Crige's front only lets signed-in people reach "/"; anonymous visitors arrive on local dev.
app.get("/", async (c) => {
  const who = await crigeIdentity(c.req.raw, c.env.CRIGE_APP_ID, c.env.DEV_LOCAL_JWKS);
  c.header("Cache-Control", "no-store");
  return c.redirect(who ? "/admin" : "/subscribe", 302);
});

// The public pages. Anything added for anonymous visitors must also be listed in crige.json auth.public.
app.get("/subscribe", async (c) => {
  const s = await loadSettings(c.env);
  return c.html(signupPage(s.fromName, s.privacyUrl, credit(s, "signup")));
});

app.get("/embed", async (c) => {
  const s = await loadSettings(c.env);
  return c.html(embedPage(s.privacyUrl, credit(s, "embed")));
});

// Allow the subscribe endpoint to be called from your own website.
app.use("/api/subscribe", cors());

async function readParams(c: Context<App>): Promise<Record<string, unknown>> {
  const ct = c.req.header("content-type") || "";
  const raw: unknown = ct.includes("application/json")
    ? await c.req.json().catch(() => ({}))
    : await c.req.parseBody().catch(() => ({}));
  return raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
}

/** Count this signup against the visitor's hourly allowance. Only a salted hash of the IP is kept. */
async function underRateLimit(env: Bindings, ip: string): Promise<boolean> {
  await env.DB.prepare(`INSERT OR IGNORE INTO settings (key, value) VALUES ('ip_salt', ?1)`)
    .bind(crypto.randomUUID()).run();
  const salt = await env.DB.prepare(`SELECT value FROM settings WHERE key = 'ip_salt'`).first<{ value: string }>();
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${salt?.value}:${ip}`));
  const hash = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  const hour = Math.floor(Date.now() / 3_600_000);
  await env.DB.prepare(`DELETE FROM signup_limits WHERE hour < ?1`).bind(hour).run();
  const row = await env.DB.prepare(
    `INSERT INTO signup_limits (ip_hash, hour, hits) VALUES (?1, ?2, 1)
     ON CONFLICT(ip_hash, hour) DO UPDATE SET hits = hits + 1 RETURNING hits`,
  ).bind(hash, hour).first<{ hits: number }>();
  return (row?.hits ?? 1) <= SIGNUPS_PER_HOUR;
}

/** Best effort: tell the owner about a new subscriber. Never affects the visitor. */
async function notifyOwner(s: Settings, email: string, name: string | null, via: string): Promise<void> {
  if (!s.notifyEmail || !canSendEmail(s)) return;
  const lines = [`Email: ${email}`, name ? `Name: ${name}` : "", `Via: ${via}`].filter(Boolean);
  const r = await sendEmail(s, {
    to: s.notifyEmail,
    subject: `New subscriber: ${email}`,
    html: emailDocument(`<p>${lines.map(escapeHtml).join("<br>")}</p>`),
  });
  if (!r.ok) console.error("owner notification failed:", r.message);
}

app.post("/api/subscribe", async (c) => {
  const s = await loadSettings(c.env);
  const p = await readParams(c);

  if (!(await underRateLimit(c.env, c.req.header("CF-Connecting-IP") || "unknown"))) {
    return c.json({ ok: false, error: "rate_limited" }, 429);
  }
  // Honeypot: people never see this field, bots fill it in. Answer as if it worked.
  if (String(p.website ?? "")) return c.json(s.doubleOptIn ? { ok: true, pending: true } : { ok: true });

  const email = String(p.email ?? "").trim().toLowerCase();
  const name = String(p.name ?? "").trim().slice(0, 100);
  if (!EMAIL_RE.test(email) || email.length > 254) return c.json({ ok: false, error: "invalid_email" }, 400);

  const extra: Record<string, string> = {};
  for (const f of EXTRA_FIELDS) {
    const v = String(p[f.name] ?? "").trim().slice(0, 500);
    if (f.required && !v) return c.json({ ok: false, error: "missing_field", field: f.name }, 400);
    if (v) extra[f.name] = v;
  }
  const dataJson = Object.keys(extra).length ? JSON.stringify(extra) : null;

  if (s.doubleOptIn) {
    if (!canSendEmail(s)) return c.json({ ok: false, error: "email_not_configured" }, 503);
    // Insert as pending; never downgrade an already-subscribed address.
    const row = await c.env.DB.prepare(
      `INSERT INTO subscribers (email, name, status, unsub_token, confirm_token, data)
       VALUES (?1, ?2, 'pending', ?3, ?4, ?5)
       ON CONFLICT(email) DO UPDATE SET
         name = COALESCE(excluded.name, subscribers.name),
         data = COALESCE(excluded.data, subscribers.data),
         status = CASE WHEN subscribers.status = 'subscribed' THEN 'subscribed' ELSE 'pending' END,
         confirm_token = CASE WHEN subscribers.status = 'subscribed' THEN subscribers.confirm_token ELSE excluded.confirm_token END
       RETURNING status, confirm_token, unsub_token`,
    ).bind(email, name || null, crypto.randomUUID(), crypto.randomUUID(), dataJson)
      .first<{ status: string; confirm_token: string | null; unsub_token: string }>();

    // Already subscribed: same answer, so the form does not reveal who is on the list.
    if (row?.status !== "pending" || !row.confirm_token) return c.json({ ok: true, pending: true });

    const origin = new URL(c.req.url).origin;
    const link = confirmUrl(origin, row.confirm_token);
    const custom = String(c.env.CONFIRM_HTML ?? "").trim();
    const r = await sendEmail(s, {
      to: email,
      subject: String(c.env.CONFIRM_SUBJECT ?? "").trim() || "Please confirm your subscription",
      html: emailDocument(custom ? custom.replaceAll("{{confirm_url}}", link)
        : `<p>Please confirm your subscription${s.fromName ? ` to ${escapeHtml(s.fromName)}` : ""}:</p>
           <p><a href="${link}">Confirm my subscription</a></p>
           <p>If you didn't ask for this, you can ignore this email.</p>`),
      headers: listHeaders(unsubUrl(origin, row.unsub_token)),
    });
    if (!r.ok) {
      console.error("confirmation email failed:", r.message);
      return c.json({ ok: false, error: "confirmation_send_failed" }, 502);
    }
    return c.json({ ok: true, pending: true });
  }

  // Single opt-in: active immediately.
  const prior = await c.env.DB.prepare(`SELECT status FROM subscribers WHERE email = ?1`)
    .bind(email).first<{ status: string }>();
  await c.env.DB.prepare(
    `INSERT INTO subscribers (email, name, status, unsub_token, data)
     VALUES (?1, ?2, 'subscribed', ?3, ?4)
     ON CONFLICT(email) DO UPDATE SET
       status = 'subscribed',
       name = COALESCE(excluded.name, subscribers.name),
       data = COALESCE(excluded.data, subscribers.data)`,
  ).bind(email, name || null, crypto.randomUUID(), dataJson).run();
  if (prior?.status !== "subscribed") {
    c.executionCtx.waitUntil(notifyOwner(s, email, name || null, "signup form"));
  }
  return c.json({ ok: true });
});

app.get("/confirm", async (c) => {
  const s = await loadSettings(c.env);
  const token = c.req.query("t") || c.req.query("token") || "";
  const row = token
    ? await c.env.DB.prepare(
        `UPDATE subscribers SET status = 'subscribed', confirm_token = NULL, confirmed_at = datetime('now')
         WHERE confirm_token = ?1 AND status = 'pending' RETURNING email, name`,
      ).bind(token).first<{ email: string; name: string | null }>()
    : null;
  if (!row) {
    return c.html(messagePage("Link already used", "This confirmation link has already been used or is no longer valid. If you're not getting our emails, sign up again.", credit(s, "confirm")));
  }
  c.executionCtx.waitUntil(notifyOwner(s, row.email, row.name, "confirmed by email"));
  return c.html(messagePage("You're subscribed!", "Thanks for confirming. You're all set.", credit(s, "confirm")));
});

// GET only shows a button, so mail scanners that open every link can't unsubscribe anyone.
// POST does it, both from that button and from the one-click request of mail apps (RFC 8058).
app.get("/unsubscribe", async (c) => {
  const s = await loadSettings(c.env);
  const token = c.req.query("t") || c.req.query("token") || "";
  if (!token) return c.html(messagePage("Invalid link", "This unsubscribe link is incomplete.", credit(s, "unsubscribe")));
  return c.html(unsubscribePage(token, credit(s, "unsubscribe")));
});

app.post("/unsubscribe", async (c) => {
  const s = await loadSettings(c.env);
  const token = c.req.query("t") || c.req.query("token") || "";
  if (token) {
    // The address stays as the opt-out record; name and extra fields are deleted.
    await c.env.DB.prepare(
      `UPDATE subscribers SET status = 'unsubscribed', name = NULL, data = NULL,
         confirm_token = NULL, unsubscribed_at = datetime('now')
       WHERE unsub_token = ?1 AND status != 'unsubscribed'`,
    ).bind(token).run();
  }
  return (c.req.header("accept") || "").includes("text/html")
    ? c.html(messagePage("You've been unsubscribed", "You won't receive further emails.", credit(s, "unsubscribed")))
    : c.text("unsubscribed");
});

// ------------------------------------------------------------------ admin (guarded above)

app.get("/admin", (c) => c.html(adminPage(c.get("who").email || c.get("who").name || c.get("who").sub)));

app.get("/api/admin/state", async (c) => {
  const s = await loadSettings(c.env);
  const { results } = await c.env.DB.prepare(`SELECT status, COUNT(*) AS n FROM subscribers GROUP BY status`)
    .all<{ status: string; n: number }>();
  const counts: Record<string, number> = { subscribed: 0, pending: 0, unsubscribed: 0 };
  for (const r of results) counts[r.status] = r.n;
  const active = await activeCampaignId(c.env);
  const { results: recent } = await c.env.DB.prepare(
    `SELECT subject, sent_count AS sent, fail_count AS failed, created_at FROM campaigns ORDER BY id DESC LIMIT 5`,
  ).all();
  return c.json({
    ok: true,
    settings: publicSettings(s),
    blocker: campaignBlocker(s),
    counts,
    active: active === null ? null : await progress(c.env, active),
    recent,
  });
});

app.post("/api/admin/settings", async (c) => {
  const problem = await saveSettings(c.env, await readParams(c));
  if (problem) return c.json({ ok: false, error: problem }, 400);
  return c.json({ ok: true, settings: publicSettings(await loadSettings(c.env)) });
});

function readCampaign(p: Record<string, unknown>) {
  const subject = String(p.subject ?? "").trim().slice(0, 300);
  const html = String(p.html ?? "");
  if (!subject || !html.trim()) return { error: "Write a subject and a message first." };
  if (html.length > 500_000) return { error: "The message is too long (500,000 characters at most)." };
  return { subject, html };
}

app.post("/api/admin/test", async (c) => {
  const s = await loadSettings(c.env);
  if (!canSendEmail(s)) return c.json({ ok: false, error: "Add your Resend API key and from email address in Settings first." }, 400);
  const p = await readParams(c);
  const m = readCampaign(p);
  if ("error" in m) return c.json({ ok: false, error: m.error }, 400);
  const to = String(p.testEmail ?? "").trim() || c.get("who").email;
  if (!EMAIL_RE.test(to)) return c.json({ ok: false, error: "Enter a valid test email address." }, 400);
  // A throwaway token: the test's unsubscribe link changes nothing.
  const msg = campaignMessage(c.env, s, new URL(c.req.url).origin, m.subject, m.html,
    { email: to, name: c.get("who").name, unsub_token: crypto.randomUUID() });
  const r = await sendEmail(s, msg);
  if (!r.ok) return c.json({ ok: false, error: r.message }, 502);
  return c.json({ ok: true, to });
});

app.post("/api/admin/send", async (c) => {
  const s = await loadSettings(c.env);
  const blocker = campaignBlocker(s);
  if (blocker) return c.json({ ok: false, error: blocker }, 400);
  const m = readCampaign(await readParams(c));
  if ("error" in m) return c.json({ ok: false, error: m.error }, 400);
  if ((await activeCampaignId(c.env)) !== null) {
    return c.json({ ok: false, error: "A campaign is still being sent. Press Continue sending to finish it first." }, 409);
  }
  const some = await c.env.DB.prepare(`SELECT 1 FROM subscribers WHERE status = 'subscribed' LIMIT 1`).first();
  if (!some) return c.json({ ok: false, error: "There are no subscribers yet." }, 400);
  const id = await enqueueCampaign(c.env, new URL(c.req.url).origin, m.subject, m.html);
  return c.json({ ok: true, progress: id === null ? null : await progress(c.env, id) });
});

app.post("/api/admin/send-batch", async (c) => {
  const out = await sendNextBatch(c.env, await loadSettings(c.env));
  return c.json({ ok: !out.error, ...out });
});

app.get("/api/admin/export.csv", async (c) => {
  const cols = ["email", "name", "status", "data", "created_at", "confirmed_at", "unsubscribed_at"] as const;
  const { results } = await c.env.DB.prepare(`SELECT ${cols.join(", ")} FROM subscribers ORDER BY created_at, email`)
    .all<Record<string, string | null>>();
  const cell = (v: string | null | undefined) => {
    let t = v ?? "";
    // Stop spreadsheet programs from running a value as a formula.
    if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`;
    return `"${t.replaceAll('"', '""')}"`;
  };
  const csv = [cols.join(","), ...results.map((r) => cols.map((k) => cell(r[k])).join(","))].join("\r\n") + "\r\n";
  return c.body(csv, 200, {
    "content-type": "text/csv; charset=utf-8",
    "content-disposition": 'attachment; filename="subscribers.csv"',
  });
});

export default app;
