import admin from 'firebase-admin';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Request } from 'express';
import { INITIAL_COLLEGES } from '../src/lib/constants';

export const DEFAULT_HDFC_CONFIG = {
  apiKey: '28A0A35A7F14A77977410A9FA3F3E4',
  merchantId: 'SG6619',
  paymentPageClientId: 'hdfcmaster',
  baseUrl: 'https://smartgateway.hdfcuat.bank.in',
  responseKey: '46F5AFB54BF43F396716FA2611E39D',
};

export interface HdfcConfig {
  apiKey: string;
  merchantId: string;
  paymentPageClientId: string;
  baseUrl: string;
  responseKey: string;
  source: 'database' | 'environment' | 'default';
  updatedAt: string | null;
  updatedBy: string | null;
}

const KNOWN_ADMIN_EMAILS = new Set([
  'admin@internmitra.com',
  'admin@ppointern.com',
  'admin@internkendra.com',
  'gargmohit8306@gmail.com',
]);

const HDFC_FAILED_STATUSES = new Set([
  'FAILED',
  'AUTHENTICATION_FAILED',
  'AUTHORIZATION_FAILED',
  'DECLINED',
  'JUSPAY_DECLINED',
  'CANCELLED',
  'CANCELED',
  'AUTO_REFUNDED',
  'EXPIRED',
  'VOIDED',
]);

// Local fallback order cache when Firebase Admin service account key is missing/revoked
const LOCAL_ORDER_FILE = path.join(os.tmpdir(), 'ppo-hdfc-orders.json');
const localOrderCache = new Map<string, Record<string, any>>();

function loadLocalOrders(): void {
  if (localOrderCache.size > 0) return;
  try {
    if (fs.existsSync(LOCAL_ORDER_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(LOCAL_ORDER_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        for (const [k, v] of Object.entries(parsed)) {
          if (v && typeof v === 'object') {
            localOrderCache.set(k, v as Record<string, any>);
          }
        }
      }
    }
  } catch {
    // ignore corrupt cache
  }
}

function persistLocalOrders(): void {
  try {
    const obj: Record<string, any> = {};
    for (const [k, v] of localOrderCache.entries()) {
      obj[k] = v;
    }
    fs.writeFileSync(LOCAL_ORDER_FILE, JSON.stringify(obj), 'utf8');
  } catch {
    // ignore write failures
  }
}

function cleanEnvValue(value?: string): string {
  return String(value || '')
    .trim()
    .replace(/,$/, '')
    .replace(/^['"]|['"]$/g, '')
    .replace(/,$/, '')
    .trim();
}

function findServiceAccountPath(): string | null {
  const cwd = process.cwd();
  const envConfiguredPath = cleanEnvValue(
    process.env.GOOGLE_APPLICATION_CREDENTIALS || process.env.FIREBASE_SERVICE_ACCOUNT_PATH
  );
  if (envConfiguredPath) {
    const resolvedEnvPath = path.isAbsolute(envConfiguredPath)
      ? envConfiguredPath
      : path.join(cwd, envConfiguredPath);
    if (fs.existsSync(resolvedEnvPath)) return resolvedEnvPath;
  }

  const explicit = ['service-account.json', 'ppointern-firebase-adminsdk-fbsvc-163284a033.json'];
  for (const name of explicit) {
    const candidate = path.join(cwd, name);
    if (fs.existsSync(candidate)) return candidate;
  }

  try {
    const files = fs.readdirSync(cwd);
    const match = files.find((f) => f.endsWith('.json') && f.includes('firebase-adminsdk'));
    if (match) return path.join(cwd, match);
  } catch {
    // ignore directory read errors
  }

  return null;
}

export function getFirebaseProjectId(): string {
  return (
    cleanEnvValue(process.env.FIREBASE_PROJECT_ID) ||
    cleanEnvValue(process.env.VITE_FIREBASE_PROJECT_ID) ||
    'ppointern'
  );
}

function getFirebaseAdminCredential(): admin.credential.Credential {
  if (process.env.FIREBASE_SERVICE_ACCOUNT) {
    return admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT));
  }

  const projectId = getFirebaseProjectId();
  const clientEmail = cleanEnvValue(process.env.FIREBASE_CLIENT_EMAIL);
  const privateKey = process.env.FIREBASE_PRIVATE_KEY_BASE64
    ? Buffer.from(cleanEnvValue(process.env.FIREBASE_PRIVATE_KEY_BASE64), 'base64').toString('utf8')
    : process.env.FIREBASE_PRIVATE_KEY
      ? cleanEnvValue(process.env.FIREBASE_PRIVATE_KEY)
          .replace(/\\\\n/g, '\n')
          .replace(/\\n/g, '\n')
      : '';

  if (clientEmail && privateKey) {
    return admin.credential.cert({ projectId, clientEmail, privateKey });
  }

  const saPath = findServiceAccountPath();
  if (saPath) {
    const parsed = JSON.parse(fs.readFileSync(saPath, 'utf8'));
    return admin.credential.cert(parsed);
  }

  return admin.credential.applicationDefault();
}

export function isFirebaseAdminAuthError(err: any): boolean {
  const msg = String(err?.details || err?.message || '');
  return (
    err?.code === 16 ||
    msg.includes('UNAUTHENTICATED') ||
    msg.includes('Invalid JWT Signature') ||
    msg.includes('invalid_grant') ||
    msg.includes('Could not load the default credentials')
  );
}

export function formatFirebaseAdminError(err: any, fallback = 'Unknown error'): string {
  const msg = String(err?.details || err?.message || fallback);
  if (isFirebaseAdminAuthError(err)) {
    return 'Firebase Admin credentials are invalid or revoked for project "ppointern". Replace ppointern-firebase-adminsdk-fbsvc-163284a033.json (or add service-account.json / FIREBASE_CLIENT_EMAIL & FIREBASE_PRIVATE_KEY in .env) from Firebase Console.';
  }
  return msg;
}

export function getAdminApp(): typeof admin {
  if (!admin.apps.length) {
    admin.initializeApp({
      credential: getFirebaseAdminCredential(),
      projectId: getFirebaseProjectId(),
    });
  }
  return admin;
}

// --- Firestore REST API Fallback Helpers (works with user ID token / public rules) ---
function decodeFirestoreValue(val: any): any {
  if (!val || typeof val !== 'object') return val;
  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('nullValue' in val) return null;
  if ('timestampValue' in val) return val.timestampValue;
  if ('arrayValue' in val) {
    return (val.arrayValue?.values || []).map(decodeFirestoreValue);
  }
  if ('mapValue' in val) {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(val.mapValue?.fields || {})) {
      out[k] = decodeFirestoreValue(v);
    }
    return out;
  }
  return undefined;
}

function decodeFirestoreRestDoc(doc: any): { id: string; data: Record<string, any> } | null {
  if (!doc?.name) return null;
  const id = String(doc.name).split('/').pop() || '';
  const data: Record<string, any> = {};
  for (const [k, v] of Object.entries(doc.fields || {})) {
    data[k] = decodeFirestoreValue(v);
  }
  return { id, data };
}

export async function fetchDocViaRest(
  collectionName: string,
  docId: string,
  bearerToken?: string
): Promise<{ id: string; data: Record<string, any> } | null> {
  const projectId = getFirebaseProjectId();
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${collectionName}/${encodeURIComponent(docId)}`;
  const headers: Record<string, string> = {};
  if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;
  const res = await fetch(url, { headers });
  if (!res.ok) return null;
  const json = await res.json();
  return decodeFirestoreRestDoc(json);
}

export async function fetchCollectionViaRest(
  collectionName: string,
  bearerToken?: string
): Promise<Array<{ id: string; data: Record<string, any> }>> {
  const projectId = getFirebaseProjectId();
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${collectionName}?pageSize=300`;
  const headers: Record<string, string> = {};
  if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;
  const res = await fetch(url, { headers });
  if (!res.ok) return [];
  const json = await res.json();
  return (json.documents || [])
    .map(decodeFirestoreRestDoc)
    .filter((d: any): d is { id: string; data: Record<string, any> } => Boolean(d));
}

export async function findStudentByEmailViaRest(
  email: string
): Promise<{ id: string; data: Record<string, any> } | null> {
  const projectId = getFirebaseProjectId();
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents:runQuery`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'users' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'email' },
            op: 'EQUAL',
            value: { stringValue: email.trim().toLowerCase() },
          },
        },
        limit: 1,
      },
    }),
  });
  if (!res.ok) return null;
  const rows = await res.json();
  const doc = Array.isArray(rows) ? rows.find((r) => r?.document)?.document : null;
  return decodeFirestoreRestDoc(doc);
}

export function maskKey(value?: string): string {
  if (!value) return '';
  if (value.length <= 8) return '••••';
  return `${value.slice(0, 4)}••••${value.slice(-4)}`;
}

export async function getHdfcConfig(): Promise<HdfcConfig> {
  let data: Record<string, any> = {};
  try {
    const fbAdmin = getAdminApp();
    const snap = await fbAdmin.firestore().collection('privateSettings').doc('hdfc').get();
    if (snap.exists) {
      data = snap.data() || {};
    }
  } catch (err) {
    if (!isFirebaseAdminAuthError(err)) {
      console.warn('[HDFC Config] Could not read privateSettings/hdfc from Firestore:', err);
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

  const source: HdfcConfig['source'] = data.apiKey
    ? 'database'
    : envApiKey
      ? 'environment'
      : 'default';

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

export function assertHdfcConfig(config: HdfcConfig): void {
  if (!config?.apiKey || !config?.merchantId || !config?.paymentPageClientId || !config?.baseUrl) {
    throw Object.assign(
      new Error(
        'HDFC SmartGateway is not configured. Set credentials in environment variables or Admin → Site Settings.'
      ),
      { statusCode: 503 }
    );
  }
}

export function isHdfcUatConfig(config: Pick<HdfcConfig, 'baseUrl'>): boolean {
  return /(?:hdfcuat|sandbox)/i.test(String(config?.baseUrl || ''));
}

export function assertHdfcChargeCanGrantAccess(config: Pick<HdfcConfig, 'baseUrl'>): void {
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

export function isHdfcTerminalFailureStatus(status?: string): boolean {
  return HDFC_FAILED_STATUSES.has(String(status || '').trim().toUpperCase());
}

export function sanitizeHdfcOrderForLog(hdfcOrder: any): Record<string, any> | null {
  if (!hdfcOrder || typeof hdfcOrder !== 'object') return null;
  const keys = [
    'order_id',
    'id',
    'txn_id',
    'status',
    'status_id',
    'amount',
    'currency',
    'customer_id',
    'payment_method',
    'payment_method_type',
    'bank_ref_no',
    'auth_id_code',
    'resp_code',
    'resp_message',
    'error_code',
    'error_message',
    'date_created',
    'last_updated',
  ];
  const out: Record<string, any> = {};
  for (const key of keys) {
    if (hdfcOrder[key] !== undefined) {
      out[key] = hdfcOrder[key];
    }
  }
  return out;
}

export function generateHdfcOrderId(uid: string): string {
  const randomHex = crypto.randomBytes(6).toString('hex').toUpperCase();
  const uidHash = crypto
    .createHash('sha256')
    .update(`${String(uid || '')}-${crypto.randomUUID()}`)
    .digest('hex')
    .slice(0, 6)
    .toUpperCase();
  return `IM${randomHex}${uidHash}`.slice(0, 20);
}

export function signOrderToken(payload: Record<string, any>, secretKey: string): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', String(secretKey)).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyOrderToken(token: string, secretKey: string): Record<string, any> | null {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [encoded, sig] = token.split('.');
  if (!encoded || !sig) return null;
  const expected = crypto.createHmac('sha256', String(secretKey)).update(encoded).digest('base64url');
  if (sig.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    return JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

export function getOrderReferenceCandidates(reference: string): string[] {
  const value = String(reference || '').trim();
  if (!value) return [];
  const merchantOrderId = value.match(/IM[A-Z0-9]{8,}/i)?.[0];
  return Array.from(new Set([value, merchantOrderId].filter((v): v is string => Boolean(v))));
}

function isAllowedHost(host: string): boolean {
  const cleanHost = String(host || '').trim().toLowerCase();
  if (!cleanHost) return false;
  return /^[a-z0-9.-]+(?::\d{2,5})?$/.test(cleanHost);
}

export function resolveSafeAppOrigin(req: Request): string {
  const forwardedHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();
  const directHost = String(req.headers.host || '').split(',')[0].trim();
  const originHeader = String(req.headers.origin || '').trim();

  const candidateHosts = [forwardedHost, directHost];
  if (originHeader) {
    try {
      candidateHosts.push(new URL(originHeader).host);
    } catch {
      // ignore invalid origin
    }
  }

  for (const host of candidateHosts) {
    if (!host) continue;
    const isLocal = host.startsWith('localhost') || host.startsWith('127.0.0.1');
    if (isAllowedHost(host) || isLocal) {
      const forwardedProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http')
        .split(',')[0]
        .trim()
        .toLowerCase();
      const proto = isLocal ? (forwardedProto === 'https' ? 'https' : 'http') : 'https';
      return `${proto}://${host}`;
    }
  }

  for (const envUrl of [process.env.VITE_APP_URL, process.env.APP_URL, process.env.URL]) {
    if (envUrl && /^https?:\/\//i.test(envUrl)) {
      return envUrl.replace(/\/+$/, '');
    }
  }

  return 'http://localhost:5173';
}

export async function getDecodedTokenFromRequest(
  req: Request
): Promise<{ decoded: admin.auth.DecodedIdToken; rawToken: string } | null> {
  const authHeader = String(req.headers.authorization || '');
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) return null;

  try {
    const fbAdmin = getAdminApp();
    const decoded = await fbAdmin.auth().verifyIdToken(token);
    return { decoded, rawToken: token };
  } catch (err) {
    // Fallback to Firebase Auth REST lookup if Admin SDK fails
    const apiKey = cleanEnvValue(process.env.VITE_FIREBASE_API_KEY);
    if (apiKey) {
      const lookupRes = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken: token }),
        }
      );
      if (lookupRes.ok) {
        const lookupJson = await lookupRes.json();
        const u = lookupJson?.users?.[0];
        if (u?.localId) {
          return {
            decoded: { uid: u.localId, email: u.email } as admin.auth.DecodedIdToken,
            rawToken: token,
          };
        }
      }
    }
    throw err;
  }
}

export async function isAdminDecodedToken(
  decodedToken: admin.auth.DecodedIdToken | null
): Promise<boolean> {
  if (!decodedToken) return false;
  const email = String(decodedToken.email || '').toLowerCase().trim();
  if (KNOWN_ADMIN_EMAILS.has(email)) return true;

  try {
    const fbAdmin = getAdminApp();
    const adminDoc = await fbAdmin.firestore().collection('admins').doc(decodedToken.uid).get();
    const adminData = adminDoc.exists ? adminDoc.data() : null;
    return (
      adminData?.isActive === true &&
      ['admin', 'super_admin'].includes(String(adminData?.role || ''))
    );
  } catch {
    return false;
  }
}

export async function savePaymentOrderRecord(orderRecord: Record<string, any>): Promise<boolean> {
  const orderId = String(orderRecord.orderId);
  loadLocalOrders();
  localOrderCache.set(orderId, orderRecord);
  persistLocalOrders();

  try {
    const fbAdmin = getAdminApp();
    await fbAdmin.firestore().collection('paymentOrders').doc(orderId).set(orderRecord);
    return true;
  } catch (err) {
    if (isFirebaseAdminAuthError(err)) {
      console.warn(
        `[HDFC] Stored order ${orderId} in local fallback cache (Firebase Admin key invalid/revoked).`
      );
      return false;
    }
    throw err;
  }
}

export async function findPaymentOrder(
  reference: string
): Promise<{ id: string; data: Record<string, any>; fromFirestore: boolean } | null> {
  const candidates = getOrderReferenceCandidates(reference);

  try {
    const fbAdmin = getAdminApp();
    const orders = fbAdmin.firestore().collection('paymentOrders');

    for (const candidate of candidates) {
      const direct = await orders.doc(candidate).get();
      if (direct.exists) {
        return { id: direct.id, data: direct.data() || {}, fromFirestore: true };
      }
    }

    for (const field of ['orderId', 'hdfcOrderId', 'hdfcSessionId', 'sessionData.id']) {
      for (const candidate of candidates) {
        const matches = await orders.where(field, '==', candidate).limit(1).get();
        if (!matches.empty) {
          return {
            id: matches.docs[0].id,
            data: matches.docs[0].data() || {},
            fromFirestore: true,
          };
        }
      }
    }
  } catch (err) {
    if (!isFirebaseAdminAuthError(err)) {
      console.warn('[HDFC] Firestore paymentOrders lookup warning:', err);
    }
  }

  // Fallback to local order cache
  loadLocalOrders();
  for (const candidate of candidates) {
    const direct = localOrderCache.get(candidate);
    if (direct) return { id: candidate, data: direct, fromFirestore: false };
  }

  for (const [id, data] of localOrderCache.entries()) {
    for (const candidate of candidates) {
      if (
        data.orderId === candidate ||
        data.hdfcOrderId === candidate ||
        data.hdfcSessionId === candidate ||
        data.sessionData?.id === candidate
      ) {
        return { id, data, fromFirestore: false };
      }
    }
  }

  return null;
}

export async function listPendingLocalOrders(): Promise<Array<Record<string, any>>> {
  loadLocalOrders();
  return Array.from(localOrderCache.values()).filter(
    (o) => !['success', 'failed', 'expired'].includes(String(o.status || 'created'))
  );
}

export async function resolveCollegeFee(
  collegeName?: string,
  studentPaymentAmount?: unknown
): Promise<number> {
  const cleanName = String(collegeName || '').trim().toLowerCase();

  if (cleanName) {
    let collegesList: Array<Record<string, any>> = [];
    try {
      const fbAdmin = getAdminApp();
      const snapshot = await fbAdmin.firestore().collection('colleges').get();
      collegesList = snapshot.docs.map((d) => d.data());
    } catch {
      const restDocs = await fetchCollectionViaRest('colleges').catch(() => []);
      collegesList = restDocs.map((d) => d.data);
    }

    if (collegesList.length > 0) {
      let match = collegesList.find(
        (d) => (d.name || '').trim().toLowerCase() === cleanName
      );
      if (!match) {
        match = collegesList.find((d) => {
          const cName = (d.name || '').trim().toLowerCase();
          return cName && (cName.includes(cleanName) || cleanName.includes(cName));
        });
      }
      const p = Number(match?.price);
      if (Number.isFinite(p) && p >= 1) {
        return p;
      }
    }
  }

  const studentAmt = Number(studentPaymentAmount);
  if (Number.isFinite(studentAmt) && studentAmt >= 1) {
    return studentAmt;
  }

  if (cleanName) {
    const found = INITIAL_COLLEGES.find((c) => c.name.toLowerCase() === cleanName);
    if (found && Number.isFinite(Number(found.price)) && Number(found.price) >= 1) {
      return Number(found.price);
    }
  }

  return 1000;
}

export async function checkHdfcOrderStatus(config: HdfcConfig, orderId: string): Promise<any> {
  assertHdfcConfig(config);
  const endpoint = `${config.baseUrl}/orders/${orderId}`;
  const authHeader = 'Basic ' + Buffer.from(config.apiKey + ':').toString('base64');

  const response = await fetch(endpoint, {
    method: 'GET',
    headers: {
      'Content-Type': 'application/json',
      'x-merchantid': config.merchantId,
      Authorization: authHeader,
    },
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`HDFC order inquiry failed (${response.status}): ${errorText.slice(0, 150)}`);
  }

  const data = await response.json();
  console.log('[HDFC Order Status API]', JSON.stringify(sanitizeHdfcOrderForLog(data)));
  return data;
}

export function assertHdfcPaymentMatchesOrder(orderData: any, hdfcOrder: any): void {
  const expectedAmount = Number(orderData.amount);
  const gatewayAmount = Number(hdfcOrder?.amount);
  const currency = String(hdfcOrder?.currency || orderData.currency || 'INR').toUpperCase();

  if (!Number.isFinite(expectedAmount) || expectedAmount <= 0) {
    throw new Error('The local payment order has an invalid amount');
  }

  if (!Number.isFinite(gatewayAmount) || gatewayAmount <= 0) {
    throw new Error('HDFC did not return a valid charged amount');
  }

  if (Math.round(expectedAmount * 100) !== Math.round(gatewayAmount * 100)) {
    throw new Error('HDFC charged amount does not match the payment order');
  }

  if (currency !== 'INR') {
    throw new Error(`Unexpected HDFC payment currency: ${currency}`);
  }
}

export async function markHdfcPaymentSuccess(
  orderData: any,
  payment: any,
  verifiedBy: string,
  sendConfirmationEmail?: (
    student: any,
    paymentId: string,
    orderId: string,
    amount: number
  ) => Promise<any>
): Promise<{ persistedByServer: boolean; emailResult: any; emailError: string | null }> {
  const config = await getHdfcConfig();
  assertHdfcChargeCanGrantAccess(config);

  const verifiedAt = new Date().toISOString();
  const orderId = String(orderData.orderId || orderData.hdfcOrderId || payment.order_id);
  const paymentId = String(payment.id || payment.paymentId || payment.txn_id || orderId);
  const sanitizedGatewayResponse = sanitizeHdfcOrderForLog(payment);
  const amountNum = Number(orderData.amount || payment.amount || 1000);

  // Update local fallback cache
  loadLocalOrders();
  localOrderCache.set(orderId, {
    ...orderData,
    status: 'success',
    gatewayStatus: String(payment.status || 'CHARGED').toUpperCase(),
    orderId,
    paymentId,
    hdfcPaymentId: paymentId,
    razorpayPaymentId: paymentId,
    verifiedAt,
    verifiedBy,
  });
  persistLocalOrders();

  let persistedByServer = false;
  let userData: Record<string, any> = {
    fullName: orderData.studentName || '',
    email: orderData.studentEmail || '',
    college: orderData.college || '',
  };

  try {
    const fbAdmin = getAdminApp();
    const userRef = fbAdmin.firestore().collection('users').doc(orderData.userId);
    const paymentRef = fbAdmin.firestore().collection('payments').doc(paymentId);
    const orderRef = fbAdmin.firestore().collection('paymentOrders').doc(orderId);

    const userSnap = await userRef.get();
    if (userSnap.exists) {
      userData = userSnap.data() || userData;
    }

    const batch = fbAdmin.firestore().batch();
    batch.set(
      userRef,
      {
        isPaid: true,
        hasPaid: true,
        paymentStatus: 'success',
        paymentAmount: amountNum,
        paymentVerifiedAt: verifiedAt,
        paymentGateway: 'hdfc',
        orderId,
        paymentId,
        hdfcOrderId: orderId,
        hdfcPaymentId: paymentId,
        razorpayOrderId: orderId,
        razorpayPaymentId: paymentId,
        updatedAt: verifiedAt,
      },
      { merge: true }
    );

    batch.set(
      paymentRef,
      {
        id: paymentId,
        userId: orderData.userId,
        studentName: orderData.studentName || userData.fullName || '',
        studentEmail: orderData.studentEmail || userData.email || '',
        college: orderData.college || userData.college || '',
        orderId,
        paymentId,
        paymentGateway: 'hdfc',
        hdfcOrderId: orderId,
        hdfcPaymentId: paymentId,
        razorpayOrderId: orderId,
        razorpayPaymentId: paymentId,
        amount: amountNum,
        amountPaise: orderData.amountPaise || Math.round(amountNum * 100),
        currency: orderData.currency || payment.currency || 'INR',
        status: 'success',
        gatewayStatus: String(payment.status || 'CHARGED').toUpperCase(),
        gatewayResponse: sanitizedGatewayResponse,
        verifiedBy,
        timestamp: verifiedAt,
      },
      { merge: true }
    );

    batch.set(
      orderRef,
      {
        status: 'success',
        gatewayStatus: String(payment.status || 'CHARGED').toUpperCase(),
        orderId,
        paymentId,
        hdfcPaymentId: paymentId,
        razorpayPaymentId: paymentId,
        gatewayResponse: sanitizedGatewayResponse,
        lastStatusApiResponse: sanitizedGatewayResponse,
        lastStatusCheckedAt: verifiedAt,
        verifiedAt,
        verifiedBy,
      },
      { merge: true }
    );

    await batch.commit();
    persistedByServer = true;

    try {
      const roll = userData.universityRoll || userData.universityRollNo;
      if (roll) {
        const importedSnap = await fbAdmin
          .firestore()
          .collection('importedStudents')
          .where('universityRoll', '==', roll)
          .limit(1)
          .get();
        if (!importedSnap.empty) {
          await importedSnap.docs[0].ref.update({
            paymentStatus: 'success',
            paymentVerifiedAt: verifiedAt,
            paymentGateway: 'hdfc',
            paymentId,
            hdfcPaymentId: paymentId,
            razorpayPaymentId: paymentId,
          });
        }
      }
    } catch (importErr) {
      console.warn('[HDFC] importedStudents payment sync note:', importErr);
    }
  } catch (err) {
    if (!isFirebaseAdminAuthError(err)) {
      throw err;
    }
    console.warn('[HDFC] Admin Firestore write skipped (revoked/missing key); client will persist.');
  }

  let emailResult: any = null;
  let emailError: string | null = null;
  if (sendConfirmationEmail && userData.email && !userData.paymentSuccessEmailSentAt) {
    try {
      emailResult = await sendConfirmationEmail(userData, paymentId, orderId, amountNum);
      if (persistedByServer) {
        const fbAdmin = getAdminApp();
        await fbAdmin
          .firestore()
          .collection('users')
          .doc(orderData.userId)
          .set(
            {
              paymentSuccessEmailSentAt: new Date().toISOString(),
              paymentSuccessEmailForPaymentId: paymentId,
            },
            { merge: true }
          );
      }
    } catch (err: any) {
      emailError = err?.message || 'Unknown email error';
      console.warn('[HDFC] Confirmation email failed:', emailError);
    }
  }

  return { persistedByServer, emailResult, emailError };
}

export async function markHdfcPaymentFailed(orderData: any, hdfcOrder: any, checkedBy: string) {
  const checkedAt = new Date().toISOString();
  const orderId = String(orderData.orderId || orderData.hdfcOrderId || orderData.razorpayOrderId);
  const gatewayStatus = String(hdfcOrder?.status || 'FAILED').toUpperCase();
  const isTerminalFailure = isHdfcTerminalFailureStatus(gatewayStatus);
  const sanitizedGatewayResponse = sanitizeHdfcOrderForLog(hdfcOrder);

  loadLocalOrders();
  localOrderCache.set(orderId, {
    ...orderData,
    status: isTerminalFailure ? 'failed' : orderData.status || 'created',
    gatewayStatus,
    lastStatusCheckedAt: checkedAt,
  });
  persistLocalOrders();

  try {
    const fbAdmin = getAdminApp();
    const orderRef = fbAdmin.firestore().collection('paymentOrders').doc(orderId);

    if (!isTerminalFailure) {
      await orderRef.set(
        {
          gatewayStatus,
          lastStatusApiResponse: sanitizedGatewayResponse,
          lastStatusCheckedAt: checkedAt,
        },
        { merge: true }
      );
      return;
    }

    const failedPaymentId = String(hdfcOrder?.id || hdfcOrder?.txn_id || `failed_${orderId}`);
    const paymentRef = fbAdmin.firestore().collection('payments').doc(failedPaymentId);
    const errorMessage =
      hdfcOrder?.error_message || hdfcOrder?.resp_message || `Transaction ${gatewayStatus}`;

    const batch = fbAdmin.firestore().batch();
    batch.set(
      paymentRef,
      {
        id: failedPaymentId,
        userId: orderData.userId,
        studentName: orderData.studentName || '',
        studentEmail: orderData.studentEmail || '',
        college: orderData.college || '',
        orderId,
        paymentId: failedPaymentId,
        paymentGateway: 'hdfc',
        hdfcOrderId: orderId,
        hdfcPaymentId: failedPaymentId,
        amount: orderData.amount,
        amountPaise: orderData.amountPaise || Math.round(Number(orderData.amount || 0) * 100),
        currency: orderData.currency || hdfcOrder?.currency || 'INR',
        status: 'failed',
        gatewayStatus,
        errorMessage,
        gatewayResponse: sanitizedGatewayResponse,
        verifiedBy: checkedBy,
        timestamp: checkedAt,
      },
      { merge: true }
    );

    batch.set(
      orderRef,
      {
        status: 'failed',
        gatewayStatus,
        errorMessage,
        failedAt: checkedAt,
        gatewayResponse: sanitizedGatewayResponse,
        lastStatusApiResponse: sanitizedGatewayResponse,
        lastStatusCheckedAt: checkedAt,
      },
      { merge: true }
    );

    await batch.commit();
  } catch (err) {
    if (!isFirebaseAdminAuthError(err)) {
      console.warn('[HDFC] markHdfcPaymentFailed Firestore warning:', err);
    }
  }
}
