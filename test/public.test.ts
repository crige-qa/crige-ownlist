// What a visitor without a Crige sign-in can reach, and where "/" sends people.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { setKeySourceForTests } from "../src/crige-signin.ts";
import app from "../src/index.ts";
import { fakeD1 } from "./fake-d1.ts";

const { publicKey, privateKey } = await generateKeyPair("ES256");
setKeySourceForTests(createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), alg: "ES256", kid: "t" }] }));
const token = (aud = "app.abc") =>
  new SignJWT({ email: "owner@example.com" })
    .setProtectedHeader({ alg: "ES256", kid: "t" })
    .setIssuer("https://accounts.crige.com")
    .setAudience(aud)
    .setSubject("user-1")
    .setExpirationTime("10m")
    .sign(privateKey);

function setup() {
  const { db, DB } = fakeD1();
  const env = { DB, CRIGE_APP_ID: "abc" };
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  const call = (path: string, init: RequestInit = {}) =>
    app.fetch(new Request(`https://news.example.com${path}`, init), env as never, ctx as never);
  return { db, call };
}

test("the sign-up page and embed form are served anonymously", async () => {
  const { call } = setup();
  for (const path of ["/subscribe", "/subscribe?from=share", "/embed"]) {
    const res = await call(path);
    assert.equal(res.status, 200, path);
    assert.match(await res.text(), /fetch\('\/api\/subscribe'/, path);
  }
});

test("signing up, confirming and unsubscribing work anonymously", async () => {
  const { db, call } = setup();
  db.exec("INSERT INTO settings (key, value) VALUES ('double_opt_in', 'false')");
  const signup = await call("/api/subscribe", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "reader@example.com" }),
  });
  assert.equal(signup.status, 200);

  db.exec("INSERT INTO subscribers (email, status, unsub_token, confirm_token) VALUES ('p@example.com', 'pending', 'u', 'c')");
  const confirmed = await call("/confirm?t=c");
  assert.equal(confirmed.status, 200);
  const page = await confirmed.text();
  assert.match(page, /You're subscribed!/);
  assert.match(page, /<a href="\/subscribe">Home<\/a>/);

  assert.equal((await call("/unsubscribe?t=u")).status, 200);
  assert.equal((await call("/unsubscribe?t=u", { method: "POST" })).status, 200);
  const row = db.prepare("SELECT status FROM subscribers WHERE unsub_token = 'u'").get() as { status: string };
  assert.equal(row.status, "unsubscribed");
});

test("/ sends the signed-in owner to the admin page and everyone else to /subscribe", async () => {
  const { call } = setup();
  const cases: [string | undefined, string][] = [
    [await token(), "/admin"],
    [undefined, "/subscribe"],
    ["nonsense", "/subscribe"],
    [await token("app.other"), "/subscribe"],
  ];
  for (const [t, to] of cases) {
    const res = await call("/", { headers: t ? { "crige-identity": t } : {} });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), to);
    assert.equal(res.headers.get("cache-control"), "no-store");
  }
});

test("admin routes are refused without an identity, including changes", async () => {
  const { call } = setup();
  for (const path of ["/admin", "/admin/", "/api/admin/state", "/api/admin/export.csv"]) {
    assert.equal((await call(path)).status, 401, path);
  }
  for (const path of ["settings", "test", "send", "send-batch"]) {
    const res = await call(`/api/admin/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(res.status, 401, path);
  }
});

test("the admin page links to /subscribe", async () => {
  const { call } = setup();
  const res = await call("/admin", { headers: { "crige-identity": await token() } });
  assert.match(await res.text(), /<a href="\/subscribe" target="_blank">View signup page<\/a>/);
});

test("crige.json makes exactly the visitor routes public", () => {
  const { auth } = JSON.parse(readFileSync("crige.json", "utf8"));
  assert.equal(auth.mode, "crige");
  assert.deepEqual(auth.public, ["/subscribe", "/embed", "/api/subscribe", "/confirm", "/unsubscribe"]);
});
