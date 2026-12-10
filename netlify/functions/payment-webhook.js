const { getAdminApp, json } = require('./utils/firebase-admin');
const { getHdfcConfig } = require('./utils/payment-config');
const {
  assertHdfcPaymentMatchesOrder,
  checkHdfcOrderStatus,
  findPaymentOrder,
  markPaymentFailed,
  markPaymentSuccess,
} = require('./utils/payment-reconcile-core');

function getRawBody(event) {
  const body = event.body || '';
  return event.isBase64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body;
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return json(405, { error: 'Method Not Allowed' });
  }

  const firebaseAdmin = getAdminApp();
  const rawBody = getRawBody(event);

  let payload = {};
  try {
    payload = JSON.parse(rawBody || '{}');
  } catch {
    return json(400, { error: 'Invalid JSON payload' });
  }

  try {
    const hdfcOrderId =
      payload.order_id ||
      payload.orderId ||
      payload.content?.order?.order_id ||
      payload.data?.order_id ||
      payload.data?.orderId;

    if (!hdfcOrderId) {
      return json(200, { status: 'unhandled_event' });
    }

    const orderSnap = await findPaymentOrder(String(hdfcOrderId));
    if (!orderSnap) {
      return json(200, { status: 'ignored', reason: 'order_not_found' });
    }

    const orderData = orderSnap.data;
    const orderId = orderData.orderId || orderData.hdfcOrderId || orderSnap.id;

    if (orderData.status === 'success') {
      return json(200, { status: 'already_verified' });
    }

    const hdfcConfig = await getHdfcConfig();
    const hdfcOrder = await checkHdfcOrderStatus(hdfcConfig, orderId);

    if (String(hdfcOrder?.status || '').toUpperCase() === 'CHARGED') {
      assertHdfcPaymentMatchesOrder(orderData, hdfcOrder);
      const paymentObj = {
        id: hdfcOrder.id || hdfcOrder.txn_id || orderId,
        order_id: orderId,
        amount: hdfcOrder.amount || orderData.amount,
        currency: hdfcOrder.currency || 'INR',
        ...hdfcOrder,
      };
      const result = await markPaymentSuccess(firebaseAdmin, orderData, paymentObj, 'hdfc_webhook');
      return json(200, { status: 'success', result });
    }

    await markPaymentFailed(firebaseAdmin, orderData, hdfcOrder, 'hdfc_webhook');
    return json(200, { status: 'pending_or_failed', gatewayStatus: hdfcOrder?.status });
  } catch (error) {
    console.error('Payment webhook error:', error);
    return json(500, { error: 'Webhook processing failed', details: error?.message || 'Unknown error' });
  }
};
