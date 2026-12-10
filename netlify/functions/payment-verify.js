const {
  formatFirebaseAdminError,
  getAdminApp,
  getOptionalAuth,
  isAdminUser,
  json,
} = require('./utils/firebase-admin');
const { getHdfcConfig } = require('./utils/payment-config');
const {
  assertHdfcPaymentMatchesOrder,
  checkHdfcOrderStatus,
  findPaymentOrder,
  getOrderReferenceCandidates,
  markPaymentFailed,
  markPaymentSuccess,
  verifyOrderToken,
} = require('./utils/payment-reconcile-core');

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return json(405, { error: 'Method Not Allowed' });
  }

  try {
    let authCtx = null;
    try {
      authCtx = await getOptionalAuth(event);
    } catch {
      // Allow unauthenticated verification after bank redirect
    }

    const body = JSON.parse(event.body || '{}');
    const orderReference =
      body.order_id ||
      body.orderId ||
      body.hdfc_order_id ||
      body.txn_id ||
      body.transaction_id ||
      body.razorpay_order_id ||
      body.id;
    const paymentId = body.payment_id || body.paymentId || body.razorpay_payment_id;

    if (!orderReference) {
      return json(400, { status: 'failure', message: 'Missing order identifier for verification' });
    }

    const firebaseAdmin = getAdminApp();
    const hdfcConfig = await getHdfcConfig();

    let orderSnap = await findPaymentOrder(String(orderReference));
    let orderData = orderSnap?.data || null;
    let orderId = orderData?.orderId || orderData?.hdfcOrderId || orderSnap?.id;

    // Stateless fallback using HMAC-signed orderToken when Admin Firestore is unavailable
    if (!orderData && body.orderToken) {
      const tokenPayload = verifyOrderToken(body.orderToken, hdfcConfig.apiKey);
      const candidates = getOrderReferenceCandidates(String(orderReference));
      if (tokenPayload && candidates.includes(tokenPayload.orderId)) {
        orderData = tokenPayload;
        orderId = tokenPayload.orderId;
      }
    }

    // Last-resort stateless fallback for signed-in user verifying directly against HDFC customer_id
    if (!orderData && authCtx) {
      const candidateOrderId =
        getOrderReferenceCandidates(String(orderReference)).find((c) => /^IM[A-Z0-9]{8,}$/i.test(c)) ||
        String(orderReference);
      const hdfcLookup = await checkHdfcOrderStatus(hdfcConfig, candidateOrderId);
      const cleanUid = String(authCtx.decodedToken.uid || '').replace(/[^a-zA-Z0-9]/g, '');
      if (hdfcLookup?.customer_id === `CUST${cleanUid}`.slice(0, 36)) {
        orderData = {
          orderId: candidateOrderId,
          userId: authCtx.decodedToken.uid,
          amount: Number(hdfcLookup.amount || 0),
          currency: hdfcLookup.currency || 'INR',
          studentEmail: authCtx.decodedToken.email || '',
        };
        orderId = candidateOrderId;
      }
    }

    if (!orderData || !orderId) {
      return json(404, { status: 'failure', message: 'Payment order not found' });
    }

    if (authCtx) {
      const isOwnPayment = orderData.userId === authCtx.decodedToken.uid;
      const isAdmin = await isAdminUser(authCtx.decodedToken);
      if (!isOwnPayment && !isAdmin) {
        return json(403, { status: 'failure', message: 'You are not allowed to verify this payment' });
      }
    }

    if (orderData.status === 'success') {
      return json(200, {
        status: 'success',
        persistedByServer: Boolean(orderSnap?.fromFirestore),
        userId: orderData.userId,
        studentName: orderData.studentName || '',
        studentEmail: orderData.studentEmail || '',
        college: orderData.college || '',
        orderId,
        paymentId: orderData.paymentId || orderData.hdfcPaymentId || orderData.razorpayPaymentId || orderId,
        amount: orderData.amount,
        amountFormatted: Number(orderData.amount || 0).toFixed(2),
        currency: orderData.currency || 'INR',
        gatewayStatus: orderData.gatewayStatus || 'CHARGED',
        message: 'Payment already verified',
      });
    }

    const hdfcOrder = await checkHdfcOrderStatus(hdfcConfig, orderId);
    const status = String(hdfcOrder?.status || '').toUpperCase();

    if (status !== 'CHARGED') {
      await markPaymentFailed(
        firebaseAdmin,
        orderData,
        hdfcOrder,
        authCtx ? authCtx.decodedToken.uid : 'hdfc_callback'
      );
      return json(400, {
        status: 'failure',
        orderId,
        amount: orderData.amount,
        amountFormatted: Number(orderData.amount || 0).toFixed(2),
        currency: orderData.currency || 'INR',
        message: `Payment status is ${status || 'PENDING'}. Payment not yet charged.`,
        gatewayStatus: status,
      });
    }

    assertHdfcPaymentMatchesOrder(orderData, hdfcOrder);

    const verifiedPaymentId = String(hdfcOrder.id || hdfcOrder.txn_id || paymentId || orderId);
    const paymentObj = {
      id: verifiedPaymentId,
      order_id: orderId,
      amount: hdfcOrder.amount || orderData.amount,
      currency: hdfcOrder.currency || 'INR',
      ...hdfcOrder,
    };

    const verifiedBy = authCtx ? authCtx.decodedToken.uid : 'hdfc_callback';
    const result = await markPaymentSuccess(firebaseAdmin, orderData, paymentObj, verifiedBy);

    return json(200, {
      status: 'success',
      persistedByServer: result.persistedByServer,
      userId: orderData.userId,
      studentName: orderData.studentName || '',
      studentEmail: orderData.studentEmail || '',
      college: orderData.college || '',
      orderId: hdfcOrder.order_id || orderId,
      paymentId: verifiedPaymentId,
      amount: hdfcOrder.amount || orderData.amount,
      amountFormatted: Number(hdfcOrder.amount || orderData.amount || 0).toFixed(2),
      currency: hdfcOrder.currency || 'INR',
      gatewayStatus: 'CHARGED',
      message: 'Payment verified successfully with HDFC Bank SmartGateway.',
      email: result.emailResult,
      emailError: result.emailError,
    });
  } catch (error) {
    console.error('Payment verification error:', error);
    return json(error?.statusCode || 500, {
      status: 'failure',
      message: formatFirebaseAdminError(error, 'Payment verification encountered an unexpected error'),
    });
  }
};
