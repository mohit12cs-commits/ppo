const { json } = require('./utils/firebase-admin');
const { reconcilePayments } = require('./utils/payment-reconcile-core');

exports.handler = async (event) => {
  try {
    const count = Math.min(Number(event.queryStringParameters?.count) || 100, 100);
    const result = await reconcilePayments({
      limit: count,
      verifiedBy: 'admin_sync',
    });

    return json(200, {
      success: true,
      status: 'success',
      checked: result.checked,
      updated: result.updated,
      count: result.syncedItems.length,
      items: result.syncedItems,
      failures: result.failures,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error('Payment sync error:', error);
    return json(500, { error: error?.message || 'Failed to sync payments' });
  }
};
