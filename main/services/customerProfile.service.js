// One customer's profile: their details, the headline figures and the full
// order and payment history behind them.
//
// What counts, so the figures agree with the rest of the application:
//   - Cancelled orders count for nothing in the figures (as in the Returning
//     Customers report): not toward the order count, the outstanding balance
//     or the last order date. They still appear in the order history, marked
//     cancelled, so the record is complete.
//   - Total spent is the money actually received — the sum of payments — not
//     the value of the orders placed. A cancelled order cannot have payments,
//     so it adds nothing here either.
//   - Outstanding is the sum of the due amounts still owed on the remaining
//     orders.
//
// A single shop's customer has tens of orders, not thousands, so the history
// is returned whole and paged in the browser.

const mongoose = require('mongoose');
const Customer = require('../models/customer');
const Order = require('../models/order');
const Payment = require('../models/payment');
const { toCents } = require('../utils/money');

const CANCELLED = 'cancelled';

function notFound() {
  const err = new Error('Customer not found');
  err.status = 404;
  return err;
}

// The order's value after its discount, never below zero.
function netAmount(order) {
  return Math.max(toCents((Number(order.totalAmount) || 0) - (Number(order.discount) || 0)), 0);
}

// Pure: orders and payments in, profile figures and history rows out. Orders
// may arrive in any order; both histories come back newest first.
function summarizeProfile(orders, payments) {
  const byNewest = (a, b, field) => new Date(b[field] || 0) - new Date(a[field] || 0);

  const sortedOrders = [...orders].sort((a, b) => byNewest(a, b, 'createdDate'));
  const sortedPayments = [...payments].sort((a, b) => byNewest(a, b, 'date'));

  // Money received per order, for the order history's Paid column.
  const paidByOrder = new Map();
  for (const p of payments) {
    const key = String(p.orderId);
    paidByOrder.set(key, toCents((paidByOrder.get(key) || 0) + (Number(p.amount) || 0)));
  }

  const orderNoById = new Map(orders.map(o => [String(o._id), o.orderNo]));
  const counted = sortedOrders.filter(o => o.status !== CANCELLED);

  const summary = {
    totalOrders: counted.length,
    totalSpent: toCents(payments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0)),
    outstandingBalance: toCents(counted.reduce((sum, o) => sum + (Number(o.dueAmount) || 0), 0)),
    lastOrderDate: counted.length ? counted[0].createdDate : null,
  };

  const orderHistory = sortedOrders.map(o => ({
    _id: o._id,
    orderNo: o.orderNo,
    createdDate: o.createdDate,
    deliveryDate: o.deliveryDate,
    status: o.status,
    paymentStatus: o.paymentStatus,
    netAmount: netAmount(o),
    paidAmount: paidByOrder.get(String(o._id)) || 0,
    dueAmount: o.status === CANCELLED ? 0 : toCents(Number(o.dueAmount) || 0),
  }));

  const paymentHistory = sortedPayments.map(p => ({
    _id: p._id,
    date: p.date,
    orderId: p.orderId,
    orderNo: orderNoById.get(String(p.orderId)) ?? null,
    type: p.type,
    paymentMethod: p.paymentMethod,
    amount: toCents(Number(p.amount) || 0),
  }));

  return { summary, orderHistory, paymentHistory };
}

async function getCustomerProfile(customerId) {
  if (!mongoose.Types.ObjectId.isValid(customerId)) throw notFound();

  const customer = await Customer.findById(customerId).lean();
  if (!customer) throw notFound();

  const orders = await Order.find({ customerID: customer._id })
    .select('orderNo createdDate deliveryDate status paymentStatus totalAmount discount dueAmount')
    .lean();
  const payments = orders.length
    ? await Payment.find({ orderId: { $in: orders.map(o => o._id) } })
      .select('orderId amount type paymentMethod date')
      .lean()
    : [];

  return { customer, ...summarizeProfile(orders, payments) };
}

module.exports = { getCustomerProfile, summarizeProfile };
