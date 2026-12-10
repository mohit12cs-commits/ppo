const { getAdminApp } = require('./utils/firebase-admin');
const { getHdfcConfig } = require('./utils/payment-config');
const {
  assertHdfcPaymentMatchesOrder,
  checkHdfcOrderStatus,
  findPaymentOrder,
  getOrderReferenceCandidates,
  markPaymentFailed,
  markPaymentSuccess,
} = require('./utils/payment-reconcile-core');

exports.handler = async (event) => {
  try {
    const query = event.queryStringParameters || {};
    let bodyParams = {};

    if (event.body) {
      const raw = event.isBase64Encoded
        ? Buffer.from(event.body, 'base64').toString('utf8')
        : event.body;

      try {
        bodyParams = JSON.parse(raw);
      } catch {
        const parsed = new URLSearchParams(raw);
        for (const [k, v] of parsed.entries()) {
          bodyParams[k] = v;
        }
      }
    }

    const callbackReferences = [bodyParams.order_id, bodyParams.orderId, query.order_id, query.orderId]
      .flatMap((value) => (Array.isArray(value) ? value : [value]))
      .filter((value) => typeof value === 'string' && Boolean(value));

    const orderId =
      callbackReferences
        .map((value) =>
          getOrderReferenceCandidates(value).find((candidate) => /^IM[A-Z0-9]{8,}$/i.test(candidate))
        )
        .find(Boolean) || callbackReferences[0];

    const status = bodyParams.status || query.status;
    const statusId = bodyParams.status_id || query.status_id;

    const params = new URLSearchParams();
    if (orderId) params.set('order_id', String(orderId).replace(/[^a-zA-Z0-9_-]/g, ''));
    if (status) params.set('status', String(status).slice(0, 40));
    if (statusId) params.set('status_id', String(statusId).slice(0, 20));

    if (orderId) {
      try {
        const firebaseAdmin = getAdminApp();
        const orderSnap = await findPaymentOrder(String(orderId));
        if (orderSnap) {
          const orderData = orderSnap.data;
          const resolvedOrderId = orderData.orderId || orderData.hdfcOrderId || orderSnap.id;
          if (orderData.status !== 'success') {
            const hdfcConfig = await getHdfcConfig();
            const hdfcOrder = await checkHdfcOrderStatus(hdfcConfig, String(resolvedOrderId));
            if (String(hdfcOrder?.status || '').toUpperCase() === 'CHARGED') {
              assertHdfcPaymentMatchesOrder(orderData, hdfcOrder);
              const verifiedPaymentId = String(hdfcOrder.id || hdfcOrder.txn_id || resolvedOrderId);
              const paymentObj = {
                id: verifiedPaymentId,
                order_id: resolvedOrderId,
                amount: hdfcOrder.amount || orderData.amount,
                currency: hdfcOrder.currency || 'INR',
                ...hdfcOrder,
              };
              await markPaymentSuccess(firebaseAdmin, orderData, paymentObj, 'hdfc_browser_callback');
              console.log(`[Payment Callback] Proactively reconciled order ${resolvedOrderId} as SUCCESS`);
            } else {
              await markPaymentFailed(firebaseAdmin, orderData, hdfcOrder, 'hdfc_browser_callback');
            }
          }
        }
      } catch (e) {
        console.warn('[Payment Callback] Proactive check error:', e?.message || e);
      }
    }

    const redirectUrl = `/payment/verify?${params.toString()}`;
    const escapedRedirectUrl = redirectUrl.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

    return {
      statusCode: 303,
      headers: {
        Location: redirectUrl,
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate, private',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'SAMEORIGIN',
      },
      body: `<!DOCTYPE html><html><head><meta http-equiv="refresh" content="0;url=${escapedRedirectUrl}"><title>Redirecting...</title></head><body style="font-family:sans-serif;text-align:center;padding:40px;"><p>Redirecting to payment verification...</p><script>try{if(window.top&&window.top!==window){window.top.location.href=${JSON.stringify(redirectUrl)};}else{window.location.replace(${JSON.stringify(redirectUrl)});}}catch(e){window.location.href=${JSON.stringify(redirectUrl)};}</script></body></html>`,
    };
  } catch (error) {
    console.error('Callback error:', error);
    return {
      statusCode: 303,
      headers: { Location: '/payment/verify' },
      body: '',
    };
  }
};
