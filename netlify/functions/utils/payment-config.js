const { cleanEnvValue, getAdminApp, isFirebaseAdminAuthError } = require('./firebase-admin');

const DEFAULT_HDFC_CONFIG = {
  apiKey: '28A0A35A7F14A77977410A9FA3F3E4',
  merchantId: 'SG6619',
  paymentPageClientId: 'hdfcmaster',
  baseUrl: 'https://smartgateway.hdfcuat.bank.in',
  responseKey: '46F5AFB54BF43F396716FA2611E39D',
};

function maskKey(value) {
  if (!value) return '';
  if (value.length <= 8) return '••••';
  return `${value.slice(0, 4)}••••${value.slice(-4)}`;
}

async function getHdfcConfig() {
  let data = {};
  try {
    const firebaseAdmin = getAdminApp();
    const snap = await firebaseAdmin.firestore().collection('privateSettings').doc('hdfc').get();
    if (snap.exists) {
      data = snap.data() || {};
    }
  } catch (err) {
    if (!isFirebaseAdminAuthError(err)) {
      console.warn('[HDFC Config] Firestore read warning:', err?.message || err);
    }
  }

  const envApiKey = cleanEnvValue(process.env.HDFC_API_KEY);
  const envMerchantId = cleanEnvValue(process.env.HDFC_MERCHANT_ID);
  const envClientId = cleanEnvValue(process.env.HDFC_PAYMENT_PAGE_CLIENT_ID);
  const envBaseUrl = cleanEnvValue(process.env.HDFC_BASE_URL);
  const envResponseKey = cleanEnvValue(process.env.HDFC_RESPONSE_KEY);

  const apiKey = data.apiKey || envApiKey || DEFAULT_HDFC_CONFIG.apiKey;
  const merchantId = data.merchantId || envMerchantId || DEFAULT_HDFC_CONFIG.merchantId;
  const paymentPageClientId =
    data.paymentPageClientId || envClientId || DEFAULT_HDFC_CONFIG.paymentPageClientId;
  const baseUrl = (data.baseUrl || envBaseUrl || DEFAULT_HDFC_CONFIG.baseUrl).replace(/\/+$/, '');
  const responseKey = data.responseKey || envResponseKey || DEFAULT_HDFC_CONFIG.responseKey;

  const source = data.apiKey ? 'database' : envApiKey ? 'environment' : 'default';

  return {
    apiKey,
    merchantId,
    paymentPageClientId,
    baseUrl,
    responseKey,
    source,
    updatedAt: data.updatedAt || null,
    updatedBy: data.updatedBy || null,
  };
}

function assertHdfcConfig(config) {
  if (!config?.apiKey || !config?.merchantId || !config?.paymentPageClientId || !config?.baseUrl) {
    throw Object.assign(
      new Error(
        'HDFC SmartGateway is not configured. Set its credentials in environment variables or Admin → Site Settings.'
      ),
      { statusCode: 503 }
    );
  }
}

function isHdfcUatConfig(config) {
  return /(?:hdfcuat|sandbox)/i.test(String(config?.baseUrl || ''));
}

function assertHdfcChargeCanGrantAccess(config) {
  const allowUat = cleanEnvValue(process.env.HDFC_ALLOW_UAT_PAYMENT_SUCCESS);
  if (isHdfcUatConfig(config) && allowUat === 'false') {
    throw Object.assign(
      new Error(
        'HDFC UAT/sandbox confirmations cannot activate student access when HDFC_ALLOW_UAT_PAYMENT_SUCCESS=false.'
      ),
      { statusCode: 409 }
    );
  }
}

function isValidHost(host) {
  const cleanHost = String(host || '').trim().toLowerCase();
  if (!cleanHost) return false;
  return /^[a-z0-9.-]+(?::\d{2,5})?$/.test(cleanHost);
}

function resolveSafeAppOrigin(headers = {}, protocolHint = 'https') {
  const rawHost = String(headers['x-forwarded-host'] || headers.host || headers.Host || '')
    .split(',')[0]
    .trim();

  if (isValidHost(rawHost)) {
    const rawProto = String(headers['x-forwarded-proto'] || protocolHint || 'https')
      .split(',')[0]
      .trim()
      .toLowerCase();
    const isLocal = rawHost.startsWith('localhost') || rawHost.startsWith('127.0.0.1');
    const safeProto = isLocal ? (rawProto === 'https' ? 'https' : 'http') : 'https';
    return `${safeProto}://${rawHost}`;
  }

  for (const envUrl of [process.env.URL, process.env.DEPLOY_PRIME_URL, process.env.APP_URL, process.env.VITE_APP_URL]) {
    if (envUrl && /^https?:\/\//i.test(envUrl)) {
      return envUrl.replace(/\/+$/, '');
    }
  }

  return 'http://localhost:5173';
}

function sanitizeHdfcOrderForLog(hdfcOrder) {
  if (!hdfcOrder || typeof hdfcOrder !== 'object') return null;
  const fields = {
    order_id: hdfcOrder.order_id,
    id: hdfcOrder.id,
    txn_id: hdfcOrder.txn_id,
    status: hdfcOrder.status,
    status_id: hdfcOrder.status_id,
    amount: hdfcOrder.amount,
    currency: hdfcOrder.currency,
    customer_id: hdfcOrder.customer_id,
    payment_method: hdfcOrder.payment_method,
    payment_method_type: hdfcOrder.payment_method_type,
    bank_ref_no: hdfcOrder.bank_ref_no,
    auth_id_code: hdfcOrder.auth_id_code,
    resp_code: hdfcOrder.resp_code,
    resp_message: hdfcOrder.resp_message,
    error_code: hdfcOrder.error_code,
    error_message: hdfcOrder.error_message,
    date_created: hdfcOrder.date_created,
    last_updated: hdfcOrder.last_updated,
  };
  return Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
}

module.exports = {
  DEFAULT_HDFC_CONFIG,
  assertHdfcChargeCanGrantAccess,
  assertHdfcConfig,
  getHdfcConfig,
  isHdfcUatConfig,
  maskKey,
  resolveSafeAppOrigin,
  sanitizeHdfcOrderForLog,
};
