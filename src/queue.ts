// The send queue. Nothing runs in the background: the admin page calls sendNextBatch()
// repeatedly until the outbox is empty. Rows leave the queue only once Resend accepts them.
import type { Bindings } from "./env.ts";
import { sendEmail, sendEmailBatch, type OutgoingEmail, type SendResult } from "./email.ts";
import { campaignMessage } from "./message.ts";
import { campaignBlocker, type Settings } from "./settings.ts";

export const BATCH_SIZE = 50;
// When a batch is refused, this many are sent one by one per call (stays within request limits).
const SINGLES_PER_CALL = 20;
const MAX_CRASHES = 5;
const STALE = `(status = 'sending' AND claimed_at < datetime('now', '-2 minutes'))`;

type Row = { id: number; email: string; name: string | null; unsub_token: string; attempts: number; batch_key: string };

export type Progress = { campaignId: number; subject: string; sent: number; failed: number; remaining: number; total: number };

export async function progress(env: Bindings, campaignId: number): Promise<Progress | null> {
  const c = await env.DB.prepare(
    `SELECT subject, sent_count, fail_count,
       (SELECT COUNT(*) FROM outbox WHERE campaign_id = campaigns.id AND status != 'failed') AS remaining
     FROM campaigns WHERE id = ?1`,
  ).bind(campaignId).first<{ subject: string; sent_count: number; fail_count: number; remaining: number }>();
  if (!c) return null;
  return {
    campaignId, subject: c.subject, sent: c.sent_count, failed: c.fail_count, remaining: c.remaining,
    total: c.sent_count + c.fail_count + c.remaining,
  };
}

/** The campaign that still has emails waiting, if any. */
export async function activeCampaignId(env: Bindings): Promise<number | null> {
  const row = await env.DB.prepare(
    `SELECT campaign_id FROM outbox WHERE status != 'failed' ORDER BY campaign_id LIMIT 1`,
  ).first<{ campaign_id: number }>();
  return row?.campaign_id ?? null;
}

export async function enqueueCampaign(env: Bindings, origin: string, subject: string, html: string): Promise<number | null> {
  const campaign = await env.DB.prepare(
    `INSERT INTO campaigns (subject, body_html, base_url) VALUES (?1, ?2, ?3) RETURNING id`,
  ).bind(subject, html, origin).first<{ id: number }>();
  if (!campaign) return null;
  await env.DB.prepare(
    `INSERT INTO outbox (campaign_id, email, name, unsub_token)
     SELECT ?1, email, name, unsub_token FROM subscribers WHERE status = 'subscribed'`,
  ).bind(campaign.id).run();
  return campaign.id;
}

const marks = (n: number) => Array(n).fill("?").join(",");

async function markSent(env: Bindings, cid: number, ids: number[]) {
  if (!ids.length) return;
  await env.DB.batch([
    env.DB.prepare(`UPDATE campaigns SET sent_count = sent_count + (SELECT COUNT(*) FROM outbox WHERE id IN (${marks(ids.length)})) WHERE id = ?`).bind(...ids, cid),
    env.DB.prepare(`DELETE FROM outbox WHERE id IN (${marks(ids.length)})`).bind(...ids),
  ]);
}

async function markFailed(env: Bindings, cid: number, ids: number[]) {
  if (!ids.length) return;
  await env.DB.batch([
    env.DB.prepare(`UPDATE outbox SET status = 'failed' WHERE id IN (${marks(ids.length)})`).bind(...ids),
    env.DB.prepare(`UPDATE campaigns SET fail_count = fail_count + ?2 WHERE id = ?1`).bind(cid, ids.length),
  ]);
}

/**
 * Put rows back in the queue. keepKey: the request may have been accepted, so the same rows must
 * go out again under the same Idempotency-Key and Resend will not deliver them twice.
 */
async function release(env: Bindings, ids: number[], keepKey: boolean) {
  if (!ids.length) return;
  await env.DB.prepare(
    `UPDATE outbox SET status = 'pending', attempts = max(attempts - 1, 0)${keepKey ? "" : ", batch_key = NULL"}
     WHERE id IN (${marks(ids.length)})`,
  ).bind(...ids).run();
}

async function claim(env: Bindings, cid: number): Promise<Row[]> {
  const returning = `RETURNING id, email, name, unsub_token, attempts, batch_key`;
  const set = `SET status = 'sending', attempts = attempts + 1, claimed_at = datetime('now')`;
  // First, finish an earlier request whose outcome is unknown, under its original key.
  let { results } = await env.DB.prepare(
    `UPDATE outbox ${set}
     WHERE (status = 'pending' OR ${STALE}) AND campaign_id = ?1 AND batch_key = (
       SELECT batch_key FROM outbox WHERE campaign_id = ?1 AND batch_key IS NOT NULL AND (status = 'pending' OR ${STALE}) LIMIT 1
     ) ${returning}`,
  ).bind(cid).all<Row>();
  if (!results.length) {
    ({ results } = await env.DB.prepare(
      `UPDATE outbox ${set}, batch_key = ?2
       WHERE id IN (SELECT id FROM outbox WHERE campaign_id = ?1 AND status = 'pending' AND batch_key IS NULL ORDER BY id LIMIT ?3)
       ${returning}`,
    ).bind(cid, crypto.randomUUID(), BATCH_SIZE).all<Row>());
  }
  // The same order every time, so a repeated request has the same body.
  return results.sort((a, b) => a.id - b.id);
}

export type BatchOutcome = {
  progress: Progress | null;
  /** Set when the page should wait this many seconds before calling again. */
  waitSeconds?: number;
  /** Set when sending stopped and needs the owner's attention. */
  error?: string;
};

export async function sendNextBatch(env: Bindings, s: Settings): Promise<BatchOutcome> {
  const blocker = campaignBlocker(s);
  if (blocker) return { progress: null, error: blocker };

  // Anyone who unsubscribed after the campaign was queued is dropped.
  await env.DB.prepare(
    `DELETE FROM outbox WHERE (status = 'pending' OR ${STALE})
     AND email NOT IN (SELECT email FROM subscribers WHERE status = 'subscribed')`,
  ).run();

  const cid = await activeCampaignId(env);
  if (cid === null) return { progress: null };
  const campaign = await env.DB.prepare(`SELECT subject, body_html, base_url FROM campaigns WHERE id = ?1`)
    .bind(cid).first<{ subject: string; body_html: string; base_url: string }>();
  if (!campaign) return { progress: null, error: "The queued campaign could not be found." };

  let rows = await claim(env, cid);
  if (!rows.length) return { progress: await progress(env, cid), waitSeconds: 15 };

  // A row that was claimed again and again without a result is given up on.
  const stuck = rows.filter((r) => r.attempts > MAX_CRASHES).map((r) => r.id);
  await markFailed(env, cid, stuck);
  rows = rows.filter((r) => r.attempts <= MAX_CRASHES);
  if (!rows.length) return { progress: await progress(env, cid) };

  const build = (r: Row): OutgoingEmail =>
    campaignMessage(env, s, campaign.base_url, campaign.subject, campaign.body_html, r);
  const ids = rows.map((r) => r.id);
  const result = await sendEmailBatch(s, rows.map(build), rows[0]!.batch_key);

  let problem: Exclude<SendResult, { ok: true }> | null = null;
  if (result.ok || result.kind === "duplicate") {
    await markSent(env, cid, ids);
  } else if (result.kind !== "rejected") {
    problem = result;
    await release(env, ids, result.kind === "unknown");
  } else {
    // One bad address makes Resend refuse the whole batch: find it by sending one at a time.
    const sent: number[] = [];
    const failed: number[] = [];
    const now = rows.slice(0, SINGLES_PER_CALL);
    let done = 0;
    for (const r of now) {
      const one = await sendEmail(s, build(r), `${r.batch_key}-${r.id}`);
      if (one.ok || one.kind === "duplicate") sent.push(r.id);
      else if (one.kind === "rejected") {
        failed.push(r.id);
        console.error(`campaign ${cid}: one recipient was refused: ${one.message}`);
      } else {
        problem = one;
        break;
      }
      done++;
      // Resend allows only a few requests a second.
      await new Promise((resolve) => setTimeout(resolve, 550));
    }
    await markSent(env, cid, sent);
    await markFailed(env, cid, failed);
    await release(env, ids.slice(done), false);
  }

  const out: BatchOutcome = { progress: await progress(env, cid) };
  if (problem) {
    if (problem.kind === "config") out.error = problem.message;
    else {
      out.waitSeconds = 10;
      out.error = problem.message;
    }
  }
  return out;
}
