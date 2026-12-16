// Minimal, dependency-free HTML for the two public pages and confirmations.
import { EXTRA_FIELDS } from "./fields.ts";

export const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escAttr = escapeHtml;

// Render developer-defined extra fields (from src/fields.ts) as inputs.
function fieldInputs(): string {
  return EXTRA_FIELDS.map((f) => {
    const ph = escAttr(f.label) + (f.required ? "" : " (optional)");
    return `<input name="${escAttr(f.name)}" type="${f.type || "text"}" placeholder="${ph}" aria-label="${escAttr(f.label)}"${f.required ? " required" : ""}>`;
  }).join("\n       ");
}

export const STYLE = `
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center;
    font-family: -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif;
    background: #f6f7f9; color: #1a1a1a; padding: 24px; }
  @media (prefers-color-scheme: dark) { body { background: #111; color: #eee; } .card { background: #1b1b1b !important; }
    .warn { background: #2e2600; color: #e3c76a; } }
  .card { width: 100%; max-width: 480px; background: #fff; border-radius: 14px; padding: 28px; }
  h1 { font-size: 20px; margin: 0 0 6px; }
  p { color: #666; font-size: 14px; line-height: 1.5; margin: 0 0 18px; }
  label { display: block; font-size: 13px; font-weight: 600; margin: 14px 0 6px; }
  input, textarea { width: 100%; padding: 10px 12px; font: inherit; font-size: 14px;
    border: 1px solid #ccc; border-radius: 10px; background: #fff; color: #111; }
  textarea { min-height: 220px; font-family: ui-monospace, monospace; }
  button { margin-top: 16px; padding: 11px 18px; font-size: 14px; font-weight: 600;
    border: 0; border-radius: 10px; background: #1a1a1a; color: #fff; cursor: pointer; }
  button.secondary { background: #e6e6e6; color: #111; }
  .msg { margin-top: 14px; font-size: 14px; font-weight: 600; }
  .row { display: flex; gap: 10px; flex-wrap: wrap; }
  input:focus, textarea:focus { outline: none; border-color: #1a1a1a;
    box-shadow: 0 0 0 3px rgba(26, 26, 26, 0.10); }
  /* Evenly spaced vertical form (signup) */
  form.stack { display: flex; flex-direction: column; gap: 12px; }
  form.stack button { margin-top: 4px; }
  form.stack .msg { margin-top: 0; }
  .fineprint { font-size: 12px; color: #888; margin: 0; }
  .fineprint a { color: inherit; }
  .credit { margin-top: 18px; }
  .warn { background: #fff8e1; color: #8a6d00; border-radius: 10px;
    padding: 10px 12px; font-size: 13px; line-height: 1.5; }
`;

function shell(title: string, inner: string, script = ""): string {
  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head>
<body><main class="card">${inner}</main>${script ? `<script>${script}</script>` : ""}</body></html>`;
}

// Small privacy-policy link under the form, rendered when PRIVACY_URL is set —
// the transparency link EU privacy rules expect at the point of signup.
function privacyLine(url?: string): string {
  return url
    ? `<p class="fineprint"><a href="${escAttr(url)}" target="_blank" rel="noopener">Privacy policy</a></p>`
    : "";
}

// Visible "Powered by" credit linking the project page. Controlled by
// SHOW_CREDIT (see README, Options); the caller passes the full link, or
// nothing when the credit is off.
const CREDIT_URL =
  "https://rafaelpfister.ch/en/blog/serverless-newsletter-cloudflare-workers-d1";

// Project-page link tagged with UTM parameters, so clicks show up per source
// (page vs. email) and per spot (signup, embed, unsubscribe, …).
export const creditUrl = (medium: "page" | "email", content: string) =>
  `${CREDIT_URL}?utm_source=ownlist&utm_medium=${medium}&utm_content=${content}`;

function creditLine(url?: string): string {
  return url
    ? `<p class="fineprint credit">Powered by <a href="${escAttr(url)}" target="_blank" rel="noopener">Ownlist</a></p>`
    : "";
}

// Honeypot: kept off screen and out of the tab order; only bots fill it in.
const HONEYPOT = `<div style="position:absolute;left:-10000px" aria-hidden="true"><label>Leave this empty<input name="website" type="text" tabindex="-1" autocomplete="off"></label></div>`;

// Client-side submit handler shared by the hosted and embedded forms.
// Collects every named input (email, name, extra fields, honeypot).
const SUBMIT_JS = `document.getElementById('f').addEventListener('submit', async (e) => {
  e.preventDefault();
  const m = document.getElementById('m');
  const body = {};
  e.target.querySelectorAll('[name]').forEach((el) => { if (el.name) body[el.name] = el.value; });
  const r = await fetch('/api/subscribe', { method:'POST',
    headers:{'Content-Type':'application/json'}, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  m.textContent = r.ok
    ? (j.pending ? "Almost there — check your inbox to confirm." : "Thanks — you're in!")
    : j.error === 'rate_limited' ? "Too many sign-ups from your network. Please try again in an hour."
    : j.error === 'email_not_configured' ? "Sign-ups aren't open yet. Please try again later."
    : j.error === 'confirmation_send_failed' ? "We couldn't send the confirmation email. Please try again later."
    : j.error === 'missing_field' ? "Please fill in all required fields."
    : "Please check your email address.";
  if (r.ok && !j.pending) e.target.reset();
});`;

export function signupPage(listName: string, privacyUrl?: string, credit?: string): string {
  return shell(
    listName ? `Subscribe to ${listName}` : "Subscribe",
    `<h1>Subscribe to ${listName ? escapeHtml(listName) : "the newsletter"}</h1>
     <p>Get new posts by email. No spam, unsubscribe anytime.</p>
     <form id="f" class="stack">
       <input name="name" type="text" placeholder="Your name (optional)" aria-label="Name">
       <input name="email" type="email" placeholder="you@example.com" required aria-label="Email">
       ${fieldInputs()}
       ${HONEYPOT}
       <button>Subscribe</button>
       <div class="msg" id="m" role="status"></div>
       ${privacyLine(privacyUrl)}
     </form>
     ${creditLine(credit)}`,
    SUBMIT_JS,
  );
}

// Transparent, chrome-free form for embedding on the user's own site
// (via <iframe src="/embed"> or the /embed page). Posts to the same origin.
export function embedPage(privacyUrl?: string, credit?: string): string {
  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Subscribe</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body { margin: 0; background: transparent;
    font-family: -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif; }
  form { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
  input { flex: 1 1 180px; padding: 10px 12px; font: inherit; font-size: 14px;
    border: 1px solid #ccc; border-radius: 10px; background: #fff; color: #111; }
  input:focus { outline: none; border-color: #1a1a1a; box-shadow: 0 0 0 3px rgba(0, 0, 0, 0.08); }
  button { padding: 10px 16px; font: inherit; font-size: 14px; font-weight: 600;
    border: 0; border-radius: 10px; background: #1a1a1a; color: #fff; cursor: pointer; }
  .msg { flex-basis: 100%; font-size: 13px; color: #555; min-height: 1em; }
  .fineprint { flex-basis: 100%; font-size: 12px; color: #888; margin: 0; }
  .fineprint a { color: inherit; }
  @media (prefers-color-scheme: dark) {
    input { background: #1b1b1b; color: #eee; border-color: #444; }
    input:focus { border-color: #eee; box-shadow: 0 0 0 3px rgba(255, 255, 255, 0.15); }
    button { background: #eee; color: #111; } .msg { color: #aaa; }
  }
</style></head>
<body>
  <form id="f">
    <input name="name" type="text" placeholder="Your name (optional)" aria-label="Name">
    <input name="email" type="email" placeholder="you@example.com" required aria-label="Email">
    ${fieldInputs()}
    ${HONEYPOT}
    <button>Subscribe</button>
    <div class="msg" id="m"></div>
    ${privacyLine(privacyUrl)}
    ${creditLine(credit)}
  </form>
  <script>${SUBMIT_JS}</script>
</body></html>`;
}

/** A short page with no links, for refused admin requests. */
export function plainPage(title: string, body: string): string {
  return shell(title, `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(body)}</p>`);
}

export function messagePage(title: string, body: string, credit?: string): string {
  return shell(title, `<h1>${title}</h1><p>${body} <a href="/subscribe">Home</a></p>${creditLine(credit)}`);
}

// Confirmation step behind the unsubscribe link: a human clicks the button,
// which fires the POST. Mail scanners that prefetch links only ever GET, so
// they can no longer unsubscribe readers by accident.
export function unsubscribePage(token: string, credit?: string): string {
  return shell(
    "Unsubscribe",
    `<h1>Unsubscribe</h1>
     <p>Click the button to stop receiving these emails.</p>
     <form method="post" action="/unsubscribe?t=${encodeURIComponent(token)}">
       <button>Unsubscribe</button>
     </form>
     ${creditLine(credit)}`,
  );
}
