import assert from "node:assert/strict";
import { test } from "node:test";
import {
  latestTailorPaymentAttempt,
  tailorPaymentDetails,
} from "../../js/tailor-payment-details.mjs";

test("tailor payment view model uses verified booking fields", () => {
  const paymentDate = new Date("2026-12-16T10:00:00.000Z");
  const details = tailorPaymentDetails({
    paymentStatus: "Advance Paid",
    advancePaymentStatus: "Paid",
    totalQuotationAmount: 2000,
    advanceAmount: 500,
    advancePaidAmount: 500,
    paidAmount: 500,
    remainingBalance: 1500,
    razorpayPaymentId: "pay_verified",
    advancePaidAt: paymentDate,
  });

  assert.deepEqual(details, {
    totalAmount: 2000,
    advanceAmount: 500,
    advanceAmountReceived: 500,
    paidAmount: 500,
    remainingAmount: 1500,
    paymentStatus: "Paid",
    paymentDate,
    transactionId: "pay_verified",
  });
});

test("legacy successful payment attempts fill in payment details missing from bookings", () => {
  const verifiedAt = new Date("2026-12-16T10:00:00.000Z");
  const details = tailorPaymentDetails(
    { paymentStatus: "Paid", totalAmount: 1500, advanceAmount: 450, remainingAmount: 1050 },
    {
      paymentStatus: "Paid",
      status: "success",
      amount: 450,
      transactionId: "pay_legacy",
      verifiedAt,
    },
  );

  assert.equal(details.paymentStatus, "Paid");
  assert.equal(details.advanceAmountReceived, 450);
  assert.equal(details.paidAmount, 450);
  assert.equal(details.remainingAmount, 1050);
  assert.equal(details.paymentDate, verifiedAt);
  assert.equal(details.transactionId, "pay_legacy");
});

test("successful attempts take precedence over later failed attempts", () => {
  const successful = {
    bookingId: "booking-1",
    paymentStatus: "Paid",
    status: "success",
    updatedAt: new Date("2026-12-16T10:00:00.000Z"),
  };
  const failed = {
    bookingId: "booking-1",
    paymentStatus: "Failed",
    status: "failed",
    updatedAt: new Date("2026-12-16T11:00:00.000Z"),
  };

  assert.equal(latestTailorPaymentAttempt([failed, successful], "booking-1"), successful);
  assert.equal(
    tailorPaymentDetails({ paymentStatus: "Awaiting Payment" }, successful).paymentStatus,
    "Paid",
  );
});

test("accepted quotations default to pending and remaining balances cannot be negative", () => {
  const details = tailorPaymentDetails({
    paymentStatus: "Awaiting Payment",
    totalQuotationAmount: 2000,
    advanceAmount: 500,
    remainingBalance: -25,
  });

  assert.equal(details.paymentStatus, "Pending");
  assert.equal(details.advanceAmountReceived, 0);
  assert.equal(details.remainingAmount, 2000);

  const overpaid = tailorPaymentDetails({
    paymentStatus: "Advance Paid",
    totalQuotationAmount: 2000,
    advanceAmount: 500,
    paidAmount: 2500,
  });
  assert.equal(overpaid.remainingAmount, 0);
});

test("failed and unconfirmed attempts never display as paid", () => {
  const failed = tailorPaymentDetails(
    { paymentStatus: "Awaiting Payment", totalAmount: 1500, advanceAmount: 450, remainingAmount: 1050 },
    { paymentStatus: "Failed", amount: 450 },
  );
  const pending = tailorPaymentDetails(
    { paymentStatus: "Awaiting Payment", totalAmount: 1500, advanceAmount: 450, remainingAmount: 1050 },
    { paymentStatus: "Created", amount: 450 },
  );

  assert.equal(failed.paymentStatus, "Failed");
  assert.equal(failed.advanceAmountReceived, 0);
  assert.equal(failed.paidAmount, 0);
  assert.equal(pending.paymentStatus, "Pending");
  assert.equal(pending.paidAmount, 0);
  assert.equal(pending.remainingAmount, 1500);

  const cancelled = tailorPaymentDetails(
    { paymentStatus: "Awaiting Payment", totalAmount: 1500, advanceAmount: 450 },
    { paymentStatus: "Cancelled" },
  );
  assert.equal(cancelled.paymentStatus, "Cancelled");
  assert.equal(cancelled.advanceAmountReceived, 0);
  assert.equal(cancelled.paidAmount, 0);
  assert.equal(cancelled.remainingAmount, 1500);
});
