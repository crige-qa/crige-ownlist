// node --test: tokens signed with a locally generated ES256 key, checked through the test hook.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { setKeySourceForTests } from "../src/crige-signin.ts";
import app from "../src/index.ts";

const { publicKey, privateKey } = await generateKeyPair("ES256");
const jwks = { keys: [{ ...(await exportJWK(publicKey)), alg: "ES256", kid: "t" }] };
setKeySourceForTests(createLocalJWKSet(jwks));

const now = Math.floor(Date.now() / 1000);
const token = (o: { iss?: string; aud?: string | string[]; exp?: number; sub?: string; key?: typeof privateKey } = {}) =>
  new SignJWT({ email: "owner@example.com", name: "Owner" })
    .setProtectedHeader({ alg: "ES256", kid: "t" })
    .setIssuer(o.iss ?? "https://accounts.crige.com")
    .setAudience(o.aud ?? "app.abc")
    .setSubject(o.sub ?? "user-1")
    .setExpirationTime(o.exp ?? now + 600)
    .sign(o.key ?? privateKey);

const get = (path: string, t?: string, env: object = { CRIGE_APP_ID: "abc" }, host = "news.example.com") =>
  app.fetch(new Request(`https://${host}${path}`, { headers: t ? { "crige-identity": t } : {} }), env as never);

test("the right audience passes and shows who is signed in", async () => {
  const res = await get("/admin", await token());
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Signed in as owner@example\.com/);
});

test("bad or missing tokens are refused", async () => {
  const other = (await generateKeyPair("ES256")).privateKey;
  const bad = {
    "missing": undefined,
    "garbage": "nonsense",
    "wrong audience": await token({ aud: "app.other" }),
    "extra audience": await token({ aud: ["app.abc", "app.other"] }),
    "expired": await token({ exp: now - 60 }),
    "wrong issuer": await token({ iss: "https://app.crige.com" }),
    "empty sub": await token({ sub: "" }),
    "wrong key": await token({ key: other }),
  };
  for (const [what, t] of Object.entries(bad)) {
    const page = await get("/admin", t);
    assert.equal(page.status, 401, what);
    assert.match(page.headers.get("content-type")!, /text\/html/, what);
    for (const path of ["/api/admin/state", "/api/admin/export.csv"]) {
      const res = await get(path, t);
      assert.equal(res.status, 401, `${what} ${path}`);
      assert.match(res.headers.get("content-type")!, /json/, what);
    }
  }
});

test("without CRIGE_APP_ID every admin route answers 503", async () => {
  for (const env of [{}, { CRIGE_APP_ID: "  " }]) {
    for (const path of ["/admin", "/api/admin/state", "/api/admin/export.csv"]) {
      const res = await get(path, await token(), env);
      assert.equal(res.status, 503, path);
      assert.match(await res.text(), /has not been set up by Crige yet/);
    }
  }
});

test("DEV_LOCAL_JWKS only works on this computer", async () => {
  const dev = await generateKeyPair("ES256");
  const env = {
    CRIGE_APP_ID: "abc",
    DEV_LOCAL_JWKS: JSON.stringify({ keys: [{ ...(await exportJWK(dev.publicKey)), alg: "ES256", kid: "t" }] }),
  };
  const t = await token({ key: dev.privateKey });
  assert.equal((await get("/admin", t, env, "127.0.0.1")).status, 200);
  assert.equal((await get("/admin", t, env, "localhost")).status, 200);
  assert.equal((await get("/admin", t, env, "news.example.com")).status, 401);
});

test("health needs no sign-in", async () => {
  const res = await get("/api/health", undefined, {});
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
});
