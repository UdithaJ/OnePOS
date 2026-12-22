// Single and bulk SMS go through Notify.lk API v2. Bulk SMS goes through Notify.lk API v2 in batches of at most 100
// recipients, one batch at a time, with retries that reuse the batch's
// Idempotency-Key.
//
// The Customer model and axios are stubbed through the require cache, so this
// runs without a database or network.
//
// Run: node main/__tests__/sms.test.js

const assert = require('assert');
const path = require('path');

let failures = 0;
async function test(name, fn) {
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.error(`  FAIL ${name}\n       ${err.message}`);
  }
}

const stub = (p, exports) => {
  require.cache[require.resolve(p)] = { id: p, filename: p, loaded: true, exports };
};

let customers = [];
// The service keeps the stub object it loaded with, so tests swap findImpl
// rather than the cached module.
let findImpl = async () => customers;
stub(path.join(__dirname, '..', 'models/customer.js'), { find: (...a) => findImpl(...a) });

const calls = [];
let responder;
stub(require.resolve('axios'), {
  post: async (url, body, config) => {
    calls.push({ url, body, headers: config.headers });
    return responder(body, calls.length);
  },
  get: async () => { throw new Error('v1 GET must not be used for bulk'); },
});

const { sendBulkSms, sendSms, createRateLimiter } = require('../services/messaging.service');

const ok = (body) => ({
  status: 201,
  data: {
    data: {
      campaign: { id: 'cmp_x', status: 'queued', failure_reason: null },
      messages: [].concat(body.to).map((to) => ({ to, status: 'queued' })),
    },
  },
});
const httpError = (status, code, headers = {}) => {
  const err = new Error(`HTTP ${status}`);
  err.response = { status, headers, data: { error: { code, message: code, request_id: 'r1' } } };
  return err;
};
const makeCustomers = (n) =>
  Array.from({ length: n }, (_, i) => ({ mobileNumber: `07${String(10000000 + i).padStart(8, '0')}` }));

function reset(n) {
  customers = makeCustomers(n);
  calls.length = 0;
  responder = (body) => ok(body);
  findImpl = async () => customers;
  process.env.NOTIFY_API_TOKEN = 'nlk_test';
  process.env.NOTIFY_SENDER_ID = 'MyBrand';
}

(async () => {
  await test('250 recipients go out as batches of 100, 100 and 50', async () => {
    reset(250);
    const r = await sendBulkSms({ message: 'Hello', customerIds: ['x'] });
    assert.deepStrictEqual(calls.map((c) => c.body.to.length), [100, 100, 50]);
    assert.strictEqual(r.sent, 250);
    assert.strictEqual(r.failed, 0);
    assert.strictEqual(r.batches.length, 3);
  });

  await test('request uses v2 URL, Bearer token, sender ID and E.164 numbers', async () => {
    reset(1);
    await sendBulkSms({ message: 'Hello', customerIds: ['x'] });
    const c = calls[0];
    assert.strictEqual(c.url, 'https://api.notify.lk/v2/messages');
    assert.strictEqual(c.headers.Authorization, 'Bearer nlk_test');
    assert.ok(c.headers['Idempotency-Key']);
    assert.strictEqual(c.body.from, 'MyBrand');
    assert.deepStrictEqual(c.body.to, ['+94710000000']);
    assert.strictEqual(c.body.unicode, false);
  });

  await test('Sinhala text is sent with unicode: true', async () => {
    reset(1);
    await sendBulkSms({ message: 'ආයුබෝවන්', customerIds: ['x'] });
    assert.strictEqual(calls[0].body.unicode, true);
  });

  await test('invalid numbers are skipped and duplicates sent once', async () => {
    reset(0);
    customers = [
      { mobileNumber: '0771234567' },
      { mobileNumber: '+94771234567' },
      { mobileNumber: '12345' },
      { mobileNumber: '' },
    ];
    const r = await sendBulkSms({ message: 'Hi', customerIds: ['x'] });
    assert.deepStrictEqual(calls[0].body.to, ['+94771234567']);
    assert.deepStrictEqual(r.skipped, ['12345']);
    assert.strictEqual(r.sent, 1);
  });

  await test('503 is retried with the same Idempotency-Key', async () => {
    reset(5);
    responder = (body, n) => {
      if (n === 1) throw httpError(503, 'service_unavailable', { 'retry-after': '0' });
      return ok(body);
    };
    const r = await sendBulkSms({ message: 'Hi', customerIds: ['x'] });
    assert.strictEqual(calls.length, 2);
    assert.strictEqual(calls[0].headers['Idempotency-Key'], calls[1].headers['Idempotency-Key']);
    assert.strictEqual(r.sent, 5);
  });

  await test('each batch gets its own Idempotency-Key', async () => {
    reset(150);
    await sendBulkSms({ message: 'Hi', customerIds: ['x'] });
    assert.notStrictEqual(calls[0].headers['Idempotency-Key'], calls[1].headers['Idempotency-Key']);
  });

  await test('402 stops the remaining batches', async () => {
    reset(250);
    responder = (body, n) => {
      if (n === 2) throw httpError(402, 'insufficient_balance');
      return ok(body);
    };
    const r = await sendBulkSms({ message: 'Hi', customerIds: ['x'] });
    assert.strictEqual(calls.length, 2);
    assert.strictEqual(r.sent, 100);
    assert.strictEqual(r.failed, 150);
    assert.strictEqual(r.error.code, 'insufficient_balance');
    assert.strictEqual(r.batches[2].skippedDueTo, 'insufficient_balance');
  });

  await test('422 on one batch does not stop the others', async () => {
    reset(250);
    responder = (body, n) => {
      if (n === 1) throw httpError(422, 'validation_failed');
      return ok(body);
    };
    const r = await sendBulkSms({ message: 'Hi', customerIds: ['x'] });
    assert.strictEqual(calls.length, 3);
    assert.strictEqual(r.sent, 150);
    assert.strictEqual(r.failed, 100);
  });

  await test('a campaign that comes back failed counts as not sent', async () => {
    reset(3);
    responder = () => ({
      status: 201,
      data: { data: { campaign: { id: 'cmp_x', status: 'failed', failure_reason: 'insufficient_balance' }, messages: [] } },
    });
    const r = await sendBulkSms({ message: 'Hi', customerIds: ['x'] });
    assert.strictEqual(r.sent, 0);
    assert.strictEqual(r.batches[0].failureReason, 'insufficient_balance');
  });

  await test('notSent lists the failed batch and every batch stopped after it', async () => {
    reset(250);
    responder = (body, n) => {
      if (n === 2) throw httpError(402, 'insufficient_balance');
      return ok(body);
    };
    const r = await sendBulkSms({ message: 'Hi', customerIds: ['x'] });
    assert.strictEqual(r.notSent.length, 150);
    assert.ok(r.notSent.every((n) => n.status === 402 && n.code === 'insufficient_balance'));
    assert.strictEqual(r.notSent[0].to, calls[1].body.to[0]);
  });

  await test('notSent lists only the messages Notify.lk marked failed', async () => {
    reset(3);
    responder = (body) => {
      const res = ok(body);
      res.data.data.messages[1].status = 'failed';
      return res;
    };
    const r = await sendBulkSms({ message: 'Hi', customerIds: ['x'] });
    assert.strictEqual(r.sent, 2);
    assert.deepStrictEqual(r.notSent, [{ to: calls[0].body.to[1], status: null, code: 'message_failed' }]);
  });

  await test('notSent lists every number of a campaign that came back failed', async () => {
    reset(3);
    responder = () => ({
      status: 201,
      data: { data: { campaign: { id: 'cmp_x', status: 'failed', failure_reason: 'insufficient_balance' }, messages: [] } },
    });
    const r = await sendBulkSms({ message: 'Hi', customerIds: ['x'] });
    assert.strictEqual(r.notSent.length, 3);
    assert.ok(r.notSent.every((n) => n.code === 'insufficient_balance'));
  });

  await test('notSent is empty when everything is accepted', async () => {
    reset(5);
    const r = await sendBulkSms({ message: 'Hi', customerIds: ['x'] });
    assert.deepStrictEqual(r.notSent, []);
  });

  await test('without a token it logs and sends nothing', async () => {
    reset(3);
    delete process.env.NOTIFY_API_TOKEN;
    const origLog = console.log; const origWarn = console.warn;
    console.log = () => {}; console.warn = () => {};
    try {
      const r = await sendBulkSms({ message: 'Hi', customerIds: ['x'] });
      assert.strictEqual(calls.length, 0);
      assert.strictEqual(r.logged, true);
    } finally { console.log = origLog; console.warn = origWarn; }
  });

  await test('sendSms posts one E.164 number to v2 with Bearer token', async () => {
    reset(0);
    const r = await sendSms({ to: '0771234567', message: 'Your code is 123456' });
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].url, 'https://api.notify.lk/v2/messages');
    assert.strictEqual(calls[0].headers.Authorization, 'Bearer nlk_test');
    assert.ok(calls[0].headers['Idempotency-Key']);
    assert.deepStrictEqual(calls[0].body, { from: 'MyBrand', to: '+94771234567', body: 'Your code is 123456', unicode: false });
    assert.strictEqual(r.sent, 1);
  });

  await test('sendSms does not throw on provider errors', async () => {
    reset(0);
    responder = () => { throw httpError(401, 'unauthenticated'); };
    const origErr = console.error; console.error = () => {};
    try {
      const r = await sendSms({ to: '0771234567', message: 'Hi' });
      assert.strictEqual(r.sent, 0);
      assert.strictEqual(r.error.code, 'unauthenticated');
    } finally { console.error = origErr; }
  });

  await test('sendSms skips an invalid number without calling the API', async () => {
    reset(0);
    const origErr = console.error; console.error = () => {};
    try {
      const r = await sendSms({ to: '12345', message: 'Hi' });
      assert.strictEqual(calls.length, 0);
      assert.strictEqual(r.error.code, 'invalid_number');
    } finally { console.error = origErr; }
  });

  await test('sendSms sends Sinhala as unicode', async () => {
    reset(0);
    await sendSms({ to: '0771234567', message: 'ආයුබෝවන්' });
    assert.strictEqual(calls[0].body.unicode, true);
  });

  await test('rate limiter lets 120 through, then waits for the oldest to leave the window', async () => {
    let t = 0;
    const waits = [];
    const acquire = createRateLimiter(120, 60000, {
      now: () => t,
      wait: async (ms) => { waits.push(ms); t += ms; },
    });
    for (let i = 0; i < 120; i += 1) { await acquire(); t += 100; } // 120 requests over 12s
    assert.strictEqual(waits.length, 0);
    await acquire(); // 121st at t=12s: must wait until the first leaves at t=60s
    assert.deepStrictEqual(waits, [48000]);
    assert.strictEqual(t, 60000);
  });

  await test('rate limiter serves concurrent callers in order without overshooting', async () => {
    let t = 0;
    const waits = [];
    const acquire = createRateLimiter(2, 1000, {
      now: () => t,
      wait: async (ms) => { waits.push(ms); t += ms; },
    });
    await Promise.all([acquire(), acquire(), acquire(), acquire()]);
    assert.deepStrictEqual(waits, [1000]); // 3rd waits a window; 4th fits in the same new window
  });

  if (failures) { console.error(`\n${failures} test(s) failed`); process.exit(1); }
  console.log('\nall sms tests passed');
})();
