// The admin page: write and send, watch progress, export subscribers, change settings.
import { STYLE, escapeHtml } from "./html.ts";

const ADMIN_STYLE = `
  body { display: block; padding: 24px 16px; }
  .wrap { max-width: 1120px; margin: 0 auto; }
  header { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; flex-wrap: wrap; margin-bottom: 16px; }
  header h1 { margin: 0; font-size: 22px; }
  header span, .hint { font-size: 13px; color: #777; }
  .grid { display: grid; grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr); gap: 16px; align-items: start; }
  @media (max-width: 800px) { .grid { grid-template-columns: 1fr; } }
  .col { display: grid; gap: 16px; }
  .card { max-width: none; padding: 20px 22px; }
  h2 { font-size: 16px; margin: 0 0 4px; }
  label { margin-top: 10px; }
  textarea { min-height: 150px; }
  textarea.short { min-height: 60px; font-family: inherit; }
  button { margin-top: 12px; }
  .check { display: flex; gap: 8px; align-items: center; font-weight: 500; }
  .check input { width: auto; }
  .stats { display: flex; gap: 28px; margin: 6px 0 0; }
  .stats b { display: block; font-size: 22px; }
  .stats span { font-size: 12px; color: #777; }
  progress { width: 100%; height: 10px; margin-top: 8px; accent-color: #2f7d4f; }
  [hidden] { display: none !important; }
  a.button { display: inline-block; margin-top: 12px; font-size: 14px; font-weight: 600; color: inherit; }
  code { font-size: 12px; word-break: break-all; }
  ul { padding-left: 18px; margin: 6px 0 0; font-size: 13px; line-height: 1.6; }
`;

const SCRIPT = `
const $ = (id) => document.getElementById(id);
const num = (n) => Number(n).toLocaleString('en-US');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let sending = false, blocker = null;

async function api(path, body) {
  const r = await fetch('/api/admin/' + path, body === undefined ? {} :
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) throw new Error('Your sign-in ran out. Reload the page to sign in again.');
  if (!r.ok) throw new Error(j.error || 'Something went wrong (' + r.status + ').');
  return j;
}
const say = (id, text) => { $(id).textContent = text; };
const fail = (id) => (e) => say(id, e.message);

function showProgress(p) {
  $('progress').hidden = !p;
  if (!p) return;
  $('bar').max = p.total || 1;
  $('bar').value = p.sent + p.failed;
  say('count', num(p.sent) + ' of ' + num(p.total) + ' sent' + (p.failed ? ', ' + num(p.failed) + ' failed' : '') +
    ' \\u2014 ' + p.subject);
  $('continue').hidden = sending || !p.remaining;
}

function showKey(k) {
  say('keystate', k.set ? 'A key is saved' + (k.last4 ? ', ending in ' + k.last4 : '') + '. Leave blank to keep it.' : 'No key saved yet.');
  $('removeRow').hidden = !k.set;
}

async function refresh(fillForm) {
  const j = await api('state');
  blocker = j.blocker;
  for (const k of ['subscribed', 'pending', 'unsubscribed']) say('n-' + k, num(j.counts[k] || 0));
  $('warn').hidden = !blocker;
  say('warn', blocker || '');
  showKey(j.settings.apiKey);
  if (fillForm) {
    for (const k of ['fromName', 'fromEmail', 'postalAddress', 'privacyUrl', 'notifyEmail']) $(k).value = j.settings[k];
    $('doubleOptIn').checked = j.settings.doubleOptIn;
    $('showCredit').checked = j.settings.showCredit;
  }
  showProgress(j.active);
  $('recent').replaceChildren(...j.recent.map((c) => {
    const li = document.createElement('li');
    li.textContent = c.subject + ': ' + num(c.sent) + ' sent' + (c.failed ? ', ' + num(c.failed) + ' failed' : '') + ' (' + c.created_at.slice(0, 10) + ')';
    return li;
  }));
  $('recentBox').hidden = !j.recent.length;
}

async function drain() {
  if (sending) return;
  sending = true;
  $('continue').hidden = true;
  $('send').disabled = true;
  say('m', 'Sending. You can close this page and continue later.');
  let troubles = 0, last = null;
  try {
    for (;;) {
      const j = await api('send-batch', {});
      if (j.progress) { last = j.progress; showProgress(last); }
      if (j.error && !j.waitSeconds) throw new Error(j.error);
      if (j.error && ++troubles >= 5) throw new Error(j.error + ' Press Continue sending to try again later.');
      if (!j.error) troubles = 0;
      if (!j.progress || !j.progress.remaining) break;
      if (j.waitSeconds) await sleep(j.waitSeconds * 1000);
      else await sleep(600);
    }
    say('m', last ? 'Finished: ' + num(last.sent) + ' of ' + num(last.total) + ' sent.' : 'Nothing left to send.');
  } catch (e) {
    say('m', e.message);
  }
  sending = false;
  $('send').disabled = false;
  await refresh(false).catch(fail('m'));
  if (last && !last.remaining) showProgress(last);
}

const campaign = () => ({ subject: $('subject').value, html: $('html').value });

$('test').onclick = () => {
  say('m', 'Sending a test\\u2026');
  api('test', Object.assign(campaign(), { testEmail: $('testEmail').value }))
    .then((j) => say('m', 'Test sent to ' + j.to + '.')).catch(fail('m'));
};
$('send').onclick = async () => {
  if (blocker) return say('m', blocker);
  if (!confirm('Send this to all ' + $('n-subscribed').textContent + ' subscribers?')) return;
  try { showProgress((await api('send', campaign())).progress); } catch (e) { return say('m', e.message); }
  drain();
};
$('continue').onclick = drain;
$('settings').onsubmit = (e) => {
  e.preventDefault();
  const body = { resendApiKey: $('resendApiKey').value, removeApiKey: $('removeApiKey').checked,
    doubleOptIn: $('doubleOptIn').checked, showCredit: $('showCredit').checked };
  for (const k of ['fromName', 'fromEmail', 'postalAddress', 'privacyUrl', 'notifyEmail']) body[k] = $(k).value;
  api('settings', body).then(() => {
    $('resendApiKey').value = ''; $('removeApiKey').checked = false;
    say('sm', 'Settings saved.');
    return refresh(true);
  }).catch(fail('sm'));
};
say('embed', '<iframe src="' + location.origin + '/embed" style="width:100%;max-width:420px;height:110px;border:0"></iframe>');
refresh(true).catch(fail('m'));
`;

export function adminPage(signedInAs: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Newsletter admin</title><style>${STYLE}${ADMIN_STYLE}</style></head>
<body><div class="wrap">
<header><h1>Newsletter admin</h1><span>Signed in as ${escapeHtml(signedInAs)} · <a href="/subscribe" target="_blank">View signup page</a></span></header>
<div class="warn" id="warn" role="alert" style="margin-bottom:16px" hidden></div>
<div class="grid">
  <div class="col">
    <section class="card">
      <h2>Write a campaign</h2>
      <div class="hint">An unsubscribe link and your postal address are added at the bottom of every email.</div>
      <label for="subject">Subject</label>
      <input id="subject" placeholder="This week's news">
      <label for="html">Message (HTML)</label>
      <textarea id="html" placeholder="&lt;p&gt;Hello {{name}},&lt;/p&gt;"></textarea>
      <div class="hint">You can use {{name}}, {{email}} and {{unsubscribe_url}}.</div>
      <label for="testEmail">Test address (blank sends the test to you)</label>
      <input id="testEmail" type="email" placeholder="you@example.com">
      <div class="row">
        <button type="button" class="secondary" id="test">Send a test to myself</button>
        <button type="button" id="send">Send to everyone</button>
      </div>
      <div id="progress" hidden>
        <progress id="bar" max="1" value="0"></progress>
        <div class="hint" id="count"></div>
        <button type="button" id="continue" hidden>Continue sending</button>
      </div>
      <div class="msg" id="m" role="status"></div>
      <div id="recentBox" hidden><label>Recent campaigns</label><ul id="recent"></ul></div>
    </section>
    <section class="card">
      <h2>Subscribers</h2>
      <div class="stats">
        <div><b id="n-subscribed">–</b><span>Subscribed</span></div>
        <div><b id="n-pending">–</b><span>Waiting to confirm</span></div>
        <div><b id="n-unsubscribed">–</b><span>Unsubscribed</span></div>
      </div>
      <a class="button" href="/api/admin/export.csv">Download CSV</a>
      <label>Put the signup form on your website</label>
      <code id="embed"></code>
    </section>
  </div>
  <section class="card">
    <h2>Settings</h2>
    <form id="settings">
      <label for="resendApiKey">Resend API key</label>
      <input id="resendApiKey" type="password" autocomplete="new-password" placeholder="re_…">
      <div class="hint" id="keystate"></div>
      <label class="check" id="removeRow" hidden><input type="checkbox" id="removeApiKey"> Remove the saved key</label>
      <label for="fromName">From name</label>
      <input id="fromName" placeholder="Jane's Newsletter">
      <label for="fromEmail">From email (on a domain you verified in Resend)</label>
      <input id="fromEmail" type="email" placeholder="news@yourdomain.com">
      <label for="postalAddress">Postal address (required before your first campaign)</label>
      <textarea id="postalAddress" class="short" placeholder="Acme Ltd, 1 Main Street, Springfield"></textarea>
      <label for="privacyUrl">Privacy policy link</label>
      <input id="privacyUrl" type="url" placeholder="https://yourdomain.com/privacy">
      <label for="notifyEmail">Tell me about new subscribers at</label>
      <input id="notifyEmail" type="email" placeholder="Leave blank for no emails">
      <label class="check"><input type="checkbox" id="doubleOptIn"> Ask new subscribers to confirm by email</label>
      <label class="check"><input type="checkbox" id="showCredit"> Show "Powered by Ownlist"</label>
      <button>Save settings</button>
      <div class="msg" id="sm" role="status"></div>
    </form>
  </section>
</div></div>
<script>${SCRIPT}</script>
</body></html>`;
}
