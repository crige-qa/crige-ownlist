// The send queue over a real SQLite database, with Resend replaced by a stub.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { enqueueCampaign, sendNextBatch } from "../src/queue.ts";
import { loadSettings, saveSettings } from "../src/settings.ts";

function fakeD1() {
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync("migrations").sort()) db.exec(readFileSync(`migrations/${f}`, "utf8"));
  const prepare = (sql: string) => {
    let args: any[] = [];
    // D1 numbers "?1" parameters; node:sqlite takes those by name.
    const run = <T>(fn: (st: any, a: any[]) => T) => {
      const st = db.prepare(sql);
      return /\?\d/.test(sql) ? fn(st, [Object.fromEntries(args.map((v, i) => [`?${i + 1}`, v]))]) : fn(st, args);
    };
    const s = {
      bind: (...a: any[]) => ((args = a), s),
      all: async () => ({ results: run((st, a) => st.all(...a)) }),
      first: async () => run((st, a) => st.all(...a))[0] ?? null,
      run: async () => ({ meta: run((st, a) => st.run(...a)) }),
    };
    return s;
  };
  return { db, DB: { prepare, batch: async (list: any[]) => { for (const s of list) await s.run(); } } };
}

test("an unanswered batch is repeated under the same key, and nothing is lost or doubled", async () => {
  const { db, DB } = fakeD1();
  const env = { DB } as any;
  await saveSettings(env, { resendApiKey: "re_test_key_123456", fromEmail: "a@example.com", postalAddress: "1 Main St" });
  for (let i = 0; i < 120; i++) {
    db.prepare("INSERT INTO subscribers (email, unsub_token) VALUES (?, ?)").run(`u${i}@example.com`, `t${i}`);
  }
  await enqueueCampaign(env, "https://news.example.com", "Hi", "<p>Hi</p>");

  const calls: { key: string; to: string[] }[] = [];
  let down = true;
  globalThis.fetch = (async (_url: string, init: any) => {
    calls.push({ key: init.headers["idempotency-key"], to: JSON.parse(init.body).map((m: any) => m.to[0]) });
    if (down) throw new Error("network");
    return new Response("{}");
  }) as any;

  const s = await loadSettings(env);
  const first = await sendNextBatch(env, s);
  assert.equal(first.progress!.remaining, 120);
  assert.ok(first.waitSeconds);
  down = false;
  let last = first;
  for (let i = 0; i < 5 && last.progress?.remaining; i++) last = await sendNextBatch(env, s);

  assert.equal(last.progress!.sent, 120);
  assert.equal(calls[1]!.key, calls[0]!.key);
  assert.deepEqual(calls[1]!.to, calls[0]!.to);
  assert.equal(new Set(calls.slice(1).flatMap((c) => c.to)).size, 120);
});

test("a refused key keeps everyone queued", async () => {
  const { db, DB } = fakeD1();
  const env = { DB } as any;
  await saveSettings(env, { resendApiKey: "re_test_key_123456", fromEmail: "a@example.com", postalAddress: "1 Main St" });
  db.exec("INSERT INTO subscribers (email, unsub_token) VALUES ('u@example.com', 't')");
  await enqueueCampaign(env, "https://news.example.com", "Hi", "<p>Hi</p>");
  globalThis.fetch = (async () => new Response('{"message":"bad key"}', { status: 401 })) as any;
  const out = await sendNextBatch(env, await loadSettings(env));
  assert.ok(out.error);
  assert.equal(out.waitSeconds, undefined);
  assert.deepEqual([out.progress!.remaining, out.progress!.failed], [1, 0]);
});
