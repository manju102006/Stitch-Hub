function isSuccessfulPayment(attempt) {
  return attempt?.paymentStatus === "Paid" || attempt?.status === "success";
}

function timestampValue(value) {
  const date = value?.toDate ? value.toDate() : value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date.getTime() : 0;
}

function numericAmount(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function latestTailorPaymentAttempt(paymentAttempts, bookingId, paymentType = null) {
  return paymentAttempts
    .filter((attempt) => attempt.bookingId === bookingId
      && (!paymentType || attempt.paymentType === paymentType))
    .sort((left, right) => {
      const leftSuccess = isSuccessfulPayment(left);
      const rightSuccess = isSuccessfulPayment(right);
      if (leftSuccess !== rightSuccess) return leftSuccess ? -1 : 1;
      return timestampValue(right.updatedAt || right.createdAt)
        - timestampValue(left.updatedAt || left.createdAt);
    })[0] || null;
}

export function tailorPaymentDetails(booking, paymentAttempt = null) {
  const isPaid = booking.advancePaymentStatus === "Paid"
    || booking.paymentStatus === "Advance Paid"
    || booking.paymentStatus === "Paid"
    || booking.paymentStatus === "Balance Requested"
    || booking.paymentStatus === "Balance Paid"
    || booking.paymentStatus === "Fully Paid"
    || numericAmount(booking.advancePaidAmount) > 0
    || isSuccessfulPayment(paymentAttempt);
  const rawTotalAmount = numericAmount(booking.totalQuotationAmount)
    ?? numericAmount(booking.totalAmount);
  const totalAmount = rawTotalAmount === null ? null : Math.max(0, rawTotalAmount);
  const rawAdvanceAmount = numericAmount(booking.advanceAmount)
    ?? (isPaid ? numericAmount(paymentAttempt?.amount) : null);
  const advanceAmount = rawAdvanceAmount === null ? null : Math.max(0, rawAdvanceAmount);
  const rawPaidAmount = numericAmount(booking.advancePaidAmount)
    ?? numericAmount(booking.paidAmount)
    ?? (isPaid ? numericAmount(paymentAttempt?.amount) ?? advanceAmount : 0);
  const paidAmount = Math.max(0, rawPaidAmount ?? 0);
  const rawRemainingAmount = totalAmount === null
    ? numericAmount(booking.remainingBalance) ?? numericAmount(booking.remainingAmount)
    : Math.round((totalAmount - paidAmount) * 100) / 100;
  const remainingAmount = rawRemainingAmount === null
    ? null
    : Math.max(0, rawRemainingAmount);
  const attemptStatus = paymentAttempt?.paymentStatus;
  const paymentStatus = isPaid
    ? "Paid"
    : attemptStatus === "Failed" || booking.advancePaymentStatus === "Failed"
      ? "Failed"
      : attemptStatus === "Cancelled" || booking.advancePaymentStatus === "Cancelled"
        ? "Cancelled"
        : attemptStatus === "Review Required" || booking.advancePaymentStatus === "Review Required"
          ? "Review Required"
          : "Pending";

  return {
    totalAmount,
    advanceAmount,
    advanceAmountReceived: isPaid ? paidAmount : 0,
    paidAmount,
    remainingAmount,
    paymentStatus,
    paymentDate: booking.advancePaidAt || booking.paymentDate || paymentAttempt?.paymentDate || paymentAttempt?.verifiedAt || null,
    transactionId: isPaid
      ? booking.razorpayPaymentId
        || paymentAttempt?.razorpayPaymentId
        || paymentAttempt?.transactionId
        || null
      : null,
  };
}
