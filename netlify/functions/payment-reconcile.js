const { json, requireAdmin } = require('./utils/firebase-admin');
const { reconcilePayments } = require('./utils/payment-reconcile-core');

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return json(405, { error: 'Method Not Allowed' });
  }

  try {
    const authResult = await requireAdmin(event);
    if (!authResult.allowed) return authResult.response;

    const result = await reconcilePayments({
      limit: 100,
      verifiedBy: authResult.decodedToken.uid,
    });

    return json(200, { status: 'success', ...result });
  } catch (error) {
    console.error('Payment reconcile error:', error);
    return json(error?.statusCode || 500, {
      status: 'error',
      message: error?.message || 'Unable to reconcile payments',
    });
  }
};
