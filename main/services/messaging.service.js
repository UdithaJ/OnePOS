const Customer = require('../models/customer');
const axios = require('axios');
const crypto = require('crypto');

// ---------------------------------------------------------------------------
// SMS via Notify.lk API v2 (POST /messages).
//
// `sendSms` sends to one number (OTP, order notifications). `sendBulkSms`
// sends one message to many customers, a whole batch per request:
//   - at most BULK_BATCH_SIZE recipients per request, batches sent one at a
//     time (parallel sends from one account get 503 service_unavailable);
//   - each batch has its own Idempotency-Key, reused on retry, so a retried
//     batch is never sent or billed twice;
//   - 429 / 503 / network errors are retried after Retry-After;
//   - 401 / 402 / 403 stop the remaining batches (they would fail the same way).
// ---------------------------------------------------------------------------

const NOTIFY_V2_URL = 'https://api.notify.lk/v2/messages';
const BULK_BATCH_SIZE = 100;
const MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_AFTER_SECONDS = 2;
const MAX_RETRY_AFTER_SECONDS = 60;
const FATAL_STATUSES = new Set([401, 402, 403]);
const RETRYABLE_STATUSES = new Set([429, 503]);

// GSM-7 alphabet (kept in step with client/src/utils/smsEncoding.ts). v2 never
// infers the encoding: non-GSM text (Sinhala, Tamil, emoji) must be sent with
// `unicode: true` or it arrives garbled.
const GSM7_BASIC =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞ ÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM7_EXT = '^{}\\[~]|€';

function isGsm7(text) {
  return [...text].every((ch) => GSM7_BASIC.includes(ch) || GSM7_EXT.includes(ch));
}

// Normalise a Sri Lankan mobile number to E.164 (+94XXXXXXXXX). Returns null
// when the number cannot be a valid E.164 number: one bad number would make
// Notify.lk reject the whole batch with 422.
function toE164(phone) {
  if (!phone) return null;
  let p = String(phone).replace(/[\s\-()]/g, '');
  if (p.startsWith('+')) p = p.slice(1);
  else if (p.startsWith('00')) p = p.slice(2);
  if (p.startsWith('0')) p = '94' + p.slice(1);
  else if (/^7\d{8}$/.test(p)) p = '94' + p;
  return /^94\d{9}$/.test(p) ? `+${p}` : null;
}

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function retryAfterMs(headers) {
  const raw = headers && (headers['retry-after'] ?? headers['Retry-After']);
  const secs = Number.parseInt(raw, 10);
  const s = Number.isFinite(secs) && secs >= 0 ? secs : DEFAULT_RETRY_AFTER_SECONDS;
  return Math.min(s, MAX_RETRY_AFTER_SECONDS) * 1000;
}

// Notify.lk allows 120 send requests a minute per account, shared by single
// and bulk sends. Every real request (retries included) waits for a slot in a
// sliding one-minute window, so neither a large bulk run nor OTPs sent during
// one push the account over the limit. A 429 is still retried after
// Retry-After as a backstop (e.g. another app using the same account).
const SEND_RATE_LIMIT_PER_MINUTE = Number(process.env.NOTIFY_RATE_LIMIT_PER_MINUTE) || 120;

function createRateLimiter(limit, windowMs = 60000, { now = Date.now, wait = sleep } = {}) {
  const stamps = [];
  let queue = Promise.resolve();
  return function acquire() {
    const slot = queue.then(async () => {
      for (;;) {
        const t = now();
        while (stamps.length && stamps[0] <= t - windowMs) stamps.shift();
        if (stamps.length < limit) { stamps.push(t); return; }
        await wait(stamps[0] + windowMs - t);
      }
    });
    queue = slot.catch(() => {});
    return slot;
  };
}

const acquireSendSlot = createRateLimiter(SEND_RATE_LIMIT_PER_MINUTE);

async function rateLimitedPost(url, payload, config) {
  await acquireSendSlot();
  return axios.post(url, payload, config);
}

// Send one batch, retrying transient failures with the same Idempotency-Key.
async function sendBatch({ token, payload }) {
  const idempotencyKey = crypto.randomUUID();
  let lastError;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      const resp = await rateLimitedPost(NOTIFY_V2_URL, payload, {
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        },
        timeout: 30000,
      });
      return { ok: true, data: resp.data, status: resp.status };
    } catch (err) {
      const status = err.response && err.response.status;
      const error = (err.response && err.response.data && err.response.data.error) || null;
      lastError = {
        status: status || null,
        code: error ? error.code : err.code || 'network_error',
        message: error ? error.message : err.message,
        requestId: error ? error.request_id : undefined,
      };
      const retryable = !status || RETRYABLE_STATUSES.has(status)
        || (status === 409 && lastError.code === 'idempotency_key_in_progress');
      if (!retryable || attempt === MAX_ATTEMPTS) break;
      await sleep(retryAfterMs(err.response && err.response.headers));
    }
  }
  return { ok: false, error: lastError };
}

// Count what a 201 response says was accepted. A campaign can come back as
// `failed` (e.g. insufficient balance) even with a success status.
function countSent(data) {
  const campaign = data && data.data && data.data.campaign;
  const messages = (data && data.data && data.data.messages) || [];
  if (campaign && campaign.status === 'failed') return 0;
  return messages.filter((m) => m && m.status !== 'failed').length;
}

// Send one SMS. Never throws: callers (OTP, order-ready notice) fire and
// forget, so failures are logged and returned as { sent: 0, error }.
async function sendSms({ to, message }) {
  const token = process.env.NOTIFY_API_TOKEN;
  const from = process.env.NOTIFY_SENDER_ID || 'NotifyDEMO';

  if (!token) {
    console.warn('[SMS] NOTIFY_API_TOKEN not set; logging instead of sending');
    console.log(`[SMS] (LOG) To: ${to} Message: ${message}`);
    return { sent: 0, logged: true };
  }

  const e164 = toE164(to);
  if (!e164) {
    console.error(`[SMS] Not a valid mobile number, not sent: ${to}`);
    return { sent: 0, error: { code: 'invalid_number', message: `Invalid mobile number: ${to}` } };
  }

  try {
    const result = await sendBatch({
      token,
      payload: { from, to: e164, body: message, unicode: !isGsm7(message) },
    });
    if (!result.ok) {
      console.error('[SMS] Error sending via Notify.lk', result.error);
      return { sent: 0, provider: 'notify.lk', error: result.error };
    }
    const sent = countSent(result.data) > 0 ? 1 : 0;
    return { sent, provider: 'notify.lk', response: result.data };
  } catch (err) {
    console.error('[SMS] Error sending via Notify.lk', err.message || err);
    return { sent: 0, error: err.message || err };
  }
}

async function sendBulkSms({ message, customerIds }) {
  const customers = await Customer.find({ _id: { $in: customerIds } });
  const rawPhones = customers.map((c) => c.mobileNumber).filter(Boolean);
  const token = process.env.NOTIFY_API_TOKEN;
  const from = process.env.NOTIFY_SENDER_ID || 'NotifyDEMO';

  const seen = new Set();
  const recipients = [];
  const skipped = [];
  for (const raw of rawPhones) {
    const e164 = toE164(raw);
    if (!e164) { skipped.push(raw); continue; }
    if (seen.has(e164)) continue;
    seen.add(e164);
    recipients.push(e164);
  }

  const base = { requested: rawPhones.length, recipients: recipients.length, skipped };

  if (recipients.length === 0) {
    return { ...base, sent: 0, failed: 0, batches: [] };
  }

  if (!token) {
    console.warn('[SMS] NOTIFY_API_TOKEN not set; logging bulk SMS instead of sending');
    console.log(`[SMS] (LOG) To ${recipients.length} recipient(s): "${message}"`);
    return { ...base, sent: 0, failed: 0, logged: true, batches: [] };
  }

  const unicode = !isGsm7(message);
  const batches = chunk(recipients, BULK_BATCH_SIZE);
  console.log(`[SMS] Bulk send to ${recipients.length} recipient(s) in ${batches.length} batch(es)`);

  const batchResults = [];
  // Every recipient that did not go out, with why, for the page's export:
  // { to, status, code }.
  const notSent = [];
  const markNotSent = (numbers, { status = null, code } = {}) => {
    for (const n of numbers) notSent.push({ to: n, status, code: code || 'not_sent' });
  };
  let sent = 0;
  let stopError = null;

  for (let i = 0; i < batches.length; i += 1) {
    const to = batches[i];
    if (stopError) {
      batchResults.push({ batch: i + 1, size: to.length, sent: 0, skippedDueTo: stopError.code });
      markNotSent(to, stopError);
      continue;
    }

    const result = await sendBatch({
      token,
      payload: { from, to, body: message, unicode },
    });

    if (result.ok) {
      const batchSent = countSent(result.data);
      const campaign = result.data && result.data.data && result.data.data.campaign;
      sent += batchSent;
      if (campaign && campaign.status === 'failed') {
        markNotSent(to, { code: campaign.failure_reason || 'campaign_failed' });
      } else {
        const messages = (result.data && result.data.data && result.data.data.messages) || [];
        for (const m of messages) {
          if (m && m.status === 'failed' && m.to) {
            notSent.push({ to: m.to, status: null, code: m.failure_reason || 'message_failed' });
          }
        }
      }
      batchResults.push({
        batch: i + 1,
        size: to.length,
        sent: batchSent,
        campaignId: campaign ? campaign.id : undefined,
        campaignStatus: campaign ? campaign.status : undefined,
        failureReason: campaign ? campaign.failure_reason : undefined,
      });
    } else {
      console.error(`[SMS] Bulk batch ${i + 1}/${batches.length} failed:`, result.error);
      batchResults.push({ batch: i + 1, size: to.length, sent: 0, error: result.error });
      markNotSent(to, result.error);
      if (result.error.status && FATAL_STATUSES.has(result.error.status)) stopError = result.error;
    }
  }

  const response = { ...base, sent, failed: recipients.length - sent, notSent, batches: batchResults };
  if (stopError) response.error = stopError;
  return response;
}


module.exports = {
  sendBulkSms,
  sendSms,
  toE164,
  isGsm7,
  BULK_BATCH_SIZE,
  createRateLimiter,
  SEND_RATE_LIMIT_PER_MINUTE,
};
