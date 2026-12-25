// The customer profile's figures and history, worked out from orders and
// payments without a database.
//
// Run: node main/__tests__/customer-profile.test.js

const assert = require('assert');

let failures = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.error(`  FAIL ${name}\n       ${err.message}`);
  }
}

const { summarizeProfile } = require('../services/customerProfile.service');

function order(id, orderNo, createdDate, fields = {}) {
  return {
    _id: id, orderNo, createdDate: new Date(createdDate),
    deliveryDate: new Date(createdDate), status: 'todo', paymentStatus: 'unpaid',
    totalAmount: 1000, discount: 0, dueAmount: 1000, ...fields,
  };
}

function payment(id, orderId, amount, date, fields = {}) {
  return { _id: id, orderId, amount, date: new Date(date), type: 'advance', paymentMethod: 'cash', ...fields };
}

console.log('customer profile');

test('a customer with no orders has zero figures and no last order date', () => {
  const { summary, orderHistory, paymentHistory } = summarizeProfile([], []);
  assert.deepStrictEqual(summary, { totalOrders: 0, totalSpent: 0, outstandingBalance: 0, lastOrderDate: null });
  assert.deepStrictEqual(orderHistory, []);
  assert.deepStrictEqual(paymentHistory, []);
});

test('figures add up across orders and payments', () => {
  const orders = [
    order('a', 1, '2026-01-01', { totalAmount: 2000, discount: 100, dueAmount: 400, paymentStatus: 'partial', status: 'done' }),
    order('b', 2, '2026-02-01', { totalAmount: 1500, dueAmount: 0, paymentStatus: 'paid', status: 'delivered' }),
  ];
  const payments = [
    payment('p1', 'a', 1500, '2026-01-01'),
    payment('p2', 'b', 1500, '2026-02-02', { type: 'full_payment', paymentMethod: 'bank' }),
  ];
  const { summary } = summarizeProfile(orders, payments);
  assert.strictEqual(summary.totalOrders, 2);
  assert.strictEqual(summary.totalSpent, 3000);
  assert.strictEqual(summary.outstandingBalance, 400);
  assert.deepStrictEqual(summary.lastOrderDate, new Date('2026-02-01'));
});

test('cancelled orders are listed but count for nothing', () => {
  const orders = [
    order('a', 1, '2026-01-01', { dueAmount: 300 }),
    order('c', 2, '2026-03-01', { status: 'cancelled', dueAmount: 1000 }),
  ];
  const { summary, orderHistory } = summarizeProfile(orders, []);
  assert.strictEqual(summary.totalOrders, 1);
  assert.strictEqual(summary.outstandingBalance, 300);
  // The later order was cancelled, so the last order is the earlier one.
  assert.deepStrictEqual(summary.lastOrderDate, new Date('2026-01-01'));
  assert.strictEqual(orderHistory.length, 2);
  assert.strictEqual(orderHistory[0].status, 'cancelled');
  assert.strictEqual(orderHistory[0].dueAmount, 0);
});

test('both histories are newest first, whatever order they arrive in', () => {
  const orders = [order('a', 1, '2026-01-01'), order('c', 3, '2026-03-01'), order('b', 2, '2026-02-01')];
  const payments = [payment('p1', 'a', 100, '2026-01-05'), payment('p3', 'c', 100, '2026-03-05'), payment('p2', 'b', 100, '2026-02-05')];
  const { orderHistory, paymentHistory } = summarizeProfile(orders, payments);
  assert.deepStrictEqual(orderHistory.map(o => o.orderNo), [3, 2, 1]);
  assert.deepStrictEqual(paymentHistory.map(p => p.orderNo), [3, 2, 1]);
});

test('each order row shows its net amount and what was paid on it', () => {
  const orders = [order('a', 7, '2026-01-01', { totalAmount: 1990, discount: 90, dueAmount: 400 })];
  const payments = [payment('p1', 'a', 1000.1, '2026-01-01'), payment('p2', 'a', 500.2, '2026-01-02')];
  const [row] = summarizeProfile(orders, payments).orderHistory;
  assert.strictEqual(row.netAmount, 1900);
  assert.strictEqual(row.paidAmount, 1500.3);
  assert.strictEqual(row.dueAmount, 400);
});

test('a payment row carries the order number it was taken on', () => {
  const orders = [order('a', 42, '2026-01-01')];
  const payments = [payment('p1', 'a', 250, '2026-01-01', { type: 'settlement', paymentMethod: 'bank' })];
  const [row] = summarizeProfile(orders, payments).paymentHistory;
  assert.strictEqual(row.orderNo, 42);
  assert.strictEqual(row.type, 'settlement');
  assert.strictEqual(row.paymentMethod, 'bank');
  assert.strictEqual(row.amount, 250);
});

if (failures) {
  console.error(`\n${failures} failing`);
  process.exitCode = 1;
} else {
  console.log('\nall passing');
}
