const { formatFirebaseAdminError, getAdminApp, json, requireAdmin } = require('./utils/firebase-admin');
const { getHdfcConfig, isHdfcUatConfig, maskKey } = require('./utils/payment-config');

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, body: '' };
  }

  if (!['GET', 'PATCH', 'POST'].includes(event.httpMethod)) {
    return json(405, { error: 'Method Not Allowed' });
  }

  try {
    const authResult = await requireAdmin(event);
    if (!authResult.allowed) return authResult.response;

    if (event.httpMethod === 'GET') {
      const config = await getHdfcConfig();
      return json(200, {
        hasDatabaseConfig: config.source === 'database',
        merchantId: config.merchantId || '',
        paymentPageClientId: config.paymentPageClientId || 'hdfcmaster',
        baseUrl: config.baseUrl || 'https://smartgateway.hdfcuat.bank.in',
        apiKeyMasked: maskKey(config.apiKey || ''),
        responseKeyMasked: maskKey(config.responseKey || ''),
        source: config.source,
        isUat: isHdfcUatConfig(config),
        updatedAt: config.updatedAt,
        updatedBy: config.updatedBy,
      });
    }

    const { merchantId, paymentPageClientId, baseUrl, apiKey, responseKey } = JSON.parse(event.body || '{}');
    if (!merchantId || typeof merchantId !== 'string' || !merchantId.trim()) {
      return json(400, { error: 'Enter a valid HDFC Merchant ID' });
    }

    const firebaseAdmin = getAdminApp();
    const settingsRef = firebaseAdmin.firestore().collection('privateSettings').doc('hdfc');
    const snap = await settingsRef.get();
    const existingData = snap.exists ? snap.data() : {};

    const payload = {
      merchantId: merchantId.trim(),
      paymentPageClientId: (paymentPageClientId || 'hdfcmaster').trim(),
      baseUrl: (baseUrl || 'https://smartgateway.hdfcuat.bank.in').trim().replace(/\/+$/, ''),
      updatedAt: new Date().toISOString(),
      updatedBy: authResult.decodedToken.uid,
      updatedByEmail: authResult.decodedToken.email || '',
    };

    if (typeof apiKey === 'string' && apiKey.trim()) {
      payload.apiKey = apiKey.trim();
    } else if (existingData.apiKey) {
      payload.apiKey = existingData.apiKey;
    }

    if (typeof responseKey === 'string' && responseKey.trim()) {
      payload.responseKey = responseKey.trim();
    } else if (existingData.responseKey) {
      payload.responseKey = existingData.responseKey;
    }

    await settingsRef.set(payload, { merge: true });

    return json(200, {
      status: 'success',
      merchantId: payload.merchantId,
      paymentPageClientId: payload.paymentPageClientId,
      baseUrl: payload.baseUrl,
      apiKeyMasked: maskKey(payload.apiKey || ''),
      responseKeyMasked: maskKey(payload.responseKey || ''),
      updatedAt: payload.updatedAt,
      source: 'database',
    });
  } catch (error) {
    console.error('Payment settings error:', error);
    return json(500, {
      error: 'Unable to update payment settings',
      details: formatFirebaseAdminError(error, 'Unknown error'),
    });
  }
};
