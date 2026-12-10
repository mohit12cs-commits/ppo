const admin = require('firebase-admin');
const fs = require('fs');
const path = require('path');

const KNOWN_ADMIN_EMAILS = new Set([
  'admin@internmitra.com',
  'admin@ppointern.com',
  'admin@internkendra.com',
  'gargmohit8306@gmail.com',
]);

function cleanEnvValue(value) {
  return String(value || '')
    .trim()
    .replace(/,$/, '')
    .replace(/^['"]|['"]$/g, '')
    .replace(/,$/, '')
    .trim();
}

function getFirebaseProjectId() {
  return (
    cleanEnvValue(process.env.FIREBASE_PROJECT_ID) ||
    cleanEnvValue(process.env.VITE_FIREBASE_PROJECT_ID) ||
    'ppointern'
  );
}

function getFirebasePrivateKey() {
  if (process.env.FIREBASE_PRIVATE_KEY_BASE64) {
    return Buffer.from(process.env.FIREBASE_PRIVATE_KEY_BASE64, 'base64').toString('utf8');
  }

  return process.env.FIREBASE_PRIVATE_KEY
    ? cleanEnvValue(process.env.FIREBASE_PRIVATE_KEY)
        .replace(/\\\\n/g, '\n')
        .replace(/\\n/g, '\n')
    : '';
}

function findServiceAccountPath() {
  const candidates = [
    path.join(process.cwd(), 'service-account.json'),
    path.join(process.cwd(), 'ppointern-firebase-adminsdk-fbsvc-163284a033.json'),
    path.join(__dirname, '..', '..', 'service-account.json'),
    path.join(__dirname, '..', '..', 'ppointern-firebase-adminsdk-fbsvc-163284a033.json'),
  ];

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // ignore
    }
  }

  try {
    const files = fs.readdirSync(process.cwd());
    const match = files.find((f) => f.endsWith('.json') && f.includes('firebase-adminsdk'));
    if (match) return path.join(process.cwd(), match);
  } catch {
    // ignore
  }

  return null;
}

function getFirebaseAdminCredential() {
  const saPath = findServiceAccountPath();
  if (saPath) {
    const parsed = JSON.parse(fs.readFileSync(saPath, 'utf8'));
    return admin.credential.cert(parsed);
  }

  if (process.env.FIREBASE_SERVICE_ACCOUNT) {
    return admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT));
  }

  const projectId = getFirebaseProjectId();
  const clientEmail = cleanEnvValue(process.env.FIREBASE_CLIENT_EMAIL);
  const privateKey = getFirebasePrivateKey();

  if (clientEmail && privateKey) {
    return admin.credential.cert({ projectId, clientEmail, privateKey });
  }

  return admin.credential.applicationDefault();
}

function getAdminApp() {
  if (!admin.apps.length) {
    admin.initializeApp({
      credential: getFirebaseAdminCredential(),
      projectId: getFirebaseProjectId(),
    });
  }
  return admin;
}

function isFirebaseAdminAuthError(err) {
  const msg = String(err?.details || err?.message || '');
  return (
    err?.code === 16 ||
    msg.includes('UNAUTHENTICATED') ||
    msg.includes('Invalid JWT Signature') ||
    msg.includes('invalid_grant') ||
    msg.includes('Could not load the default credentials')
  );
}

function formatFirebaseAdminError(err, fallback = 'Unknown error') {
  const msg = String(err?.details || err?.message || fallback);
  if (isFirebaseAdminAuthError(err)) {
    return 'Firebase Admin credentials are invalid or revoked for project "ppointern".';
  }
  return msg;
}

function json(statusCode, body) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}

async function verifyIdTokenWithFallback(token) {
  try {
    const firebaseAdmin = getAdminApp();
    return await firebaseAdmin.auth().verifyIdToken(token);
  } catch (err) {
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
          return { uid: u.localId, email: u.email || '' };
        }
      }
    }
    throw err;
  }
}

async function getOptionalAuth(event) {
  const authHeader = event.headers?.authorization || event.headers?.Authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) return null;
  const decodedToken = await verifyIdTokenWithFallback(token);
  return { decodedToken, rawToken: token };
}

async function requireSignedIn(event) {
  const authHeader = event.headers?.authorization || event.headers?.Authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    return { allowed: false, response: json(401, { error: 'Missing authorization token' }) };
  }

  try {
    const decodedToken = await verifyIdTokenWithFallback(token);
    return { allowed: true, decodedToken, rawToken: token };
  } catch (error) {
    return {
      allowed: false,
      response: json(401, {
        error: 'Unable to verify session',
        details: formatFirebaseAdminError(error, 'Invalid or expired authorization token'),
      }),
    };
  }
}

async function isAdminUser(decodedToken) {
  if (!decodedToken) return false;
  const email = String(decodedToken.email || '').toLowerCase().trim();
  if (KNOWN_ADMIN_EMAILS.has(email)) return true;

  try {
    const firebaseAdmin = getAdminApp();
    const adminDoc = await firebaseAdmin.firestore().collection('admins').doc(decodedToken.uid).get();
    const adminData = adminDoc.exists ? adminDoc.data() : null;
    return (
      adminData?.isActive === true &&
      ['admin', 'super_admin'].includes(String(adminData?.role || ''))
    );
  } catch {
    return false;
  }
}

async function requireAdmin(event) {
  const authResult = await requireSignedIn(event);
  if (!authResult.allowed) return authResult;
  if (!(await isAdminUser(authResult.decodedToken))) {
    return { allowed: false, response: json(403, { error: 'Only admins can perform this action' }) };
  }
  return authResult;
}

// Firestore REST fallback helpers
function decodeFirestoreValue(val) {
  if (!val || typeof val !== 'object') return val;
  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('nullValue' in val) return null;
  if ('timestampValue' in val) return val.timestampValue;
  if ('arrayValue' in val) return (val.arrayValue?.values || []).map(decodeFirestoreValue);
  if ('mapValue' in val) {
    const out = {};
    for (const [k, v] of Object.entries(val.mapValue?.fields || {})) {
      out[k] = decodeFirestoreValue(v);
    }
    return out;
  }
  return undefined;
}

function decodeFirestoreRestDoc(doc) {
  if (!doc?.name) return null;
  const id = String(doc.name).split('/').pop() || '';
  const data = {};
  for (const [k, v] of Object.entries(doc.fields || {})) {
    data[k] = decodeFirestoreValue(v);
  }
  return { id, data };
}

async function fetchDocViaRest(collectionName, docId, bearerToken) {
  const projectId = getFirebaseProjectId();
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${collectionName}/${encodeURIComponent(docId)}`;
  const headers = {};
  if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;
  const res = await fetch(url, { headers });
  if (!res.ok) return null;
  return decodeFirestoreRestDoc(await res.json());
}

async function fetchCollectionViaRest(collectionName, bearerToken) {
  const projectId = getFirebaseProjectId();
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${collectionName}?pageSize=300`;
  const headers = {};
  if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;
  const res = await fetch(url, { headers });
  if (!res.ok) return [];
  const data = await res.json();
  return (data.documents || []).map(decodeFirestoreRestDoc).filter(Boolean);
}

async function findStudentByEmailViaRest(email) {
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
            value: { stringValue: String(email || '').trim().toLowerCase() },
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

module.exports = {
  cleanEnvValue,
  fetchCollectionViaRest,
  fetchDocViaRest,
  findStudentByEmailViaRest,
  formatFirebaseAdminError,
  getAdminApp,
  getFirebaseProjectId,
  getOptionalAuth,
  isAdminUser,
  isFirebaseAdminAuthError,
  json,
  requireAdmin,
  requireSignedIn,
};
