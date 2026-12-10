const crypto = require('crypto');
const {
  fetchCollectionViaRest,
  fetchDocViaRest,
  findStudentByEmailViaRest,
  formatFirebaseAdminError,
  getAdminApp,
  getOptionalAuth,
  isAdminUser,
  isFirebaseAdminAuthError,
  json,
} = require('./utils/firebase-admin');
const { assertHdfcConfig, getHdfcConfig, resolveSafeAppOrigin } = require('./utils/payment-config');
const { signOrderToken } = require('./utils/payment-reconcile-core');

const FALLBACK_COLLEGES = [
  { name: 'A.N. College, Patna', price: 700 },
  { name: 'College of Commerce, Arts & Science, Patna', price: 700 },
  { name: 'T.P.S. College, Patna', price: 700 },
  { name: 'B.D. College, Patna', price: 700 },
  { name: 'J.D. Women’s College, Patna', price: 700 },
  { name: 'Nalanda College, Biharsharif', price: 700 },
  { name: 'Patna Science College', price: 1000 },
  { name: 'Gaya College, Gaya', price: 700 },
  { name: 'Mahila College Tekari, Gaya', price: 499 },
  { name: 'Other PPU Affiliated College', price: 1000 },
];

async function resolveCollegeFee(firebaseAdmin, collegeName, studentPaymentAmount) {
  const cleanName = String(collegeName || '').trim().toLowerCase();

  if (cleanName) {
    let collegesList = [];
    try {
      const snap = await firebaseAdmin.firestore().collection('colleges').get();
      collegesList = snap.docs.map((d) => d.data());
    } catch {
      const restDocs = await fetchCollectionViaRest('colleges').catch(() => []);
      collegesList = restDocs.map((d) => d.data);
    }

    if (collegesList.length > 0) {
      let match = collegesList.find((d) => (d.name || '').trim().toLowerCase() === cleanName);
      if (!match) {
        match = collegesList.find((d) => {
          const cName = (d.name || '').trim().toLowerCase();
          return cName && (cName.includes(cleanName) || cleanName.includes(cName));
        });
      }
      const p = Number(match?.price);
      if (Number.isFinite(p) && p >= 1) return p;
    }
  }

  const studentAmt = Number(studentPaymentAmount);
  if (Number.isFinite(studentAmt) && studentAmt >= 1) return studentAmt;

  if (cleanName) {
    const found = FALLBACK_COLLEGES.find((c) => c.name.toLowerCase() === cleanName);
    if (found && Number.isFinite(Number(found.price)) && Number(found.price) >= 1) {
      return Number(found.price);
    }
  }

  return 1000;
}

function generateHdfcOrderId(uid) {
  const randomHex = crypto.randomBytes(6).toString('hex').toUpperCase();
  const uidHash = crypto
    .createHash('sha256')
    .update(`${String(uid || '')}-${crypto.randomUUID()}`)
    .digest('hex')
    .slice(0, 6)
    .toUpperCase();
  return `IM${randomHex}${uidHash}`.slice(0, 20);
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return json(405, { error: 'Method Not Allowed' });
  }

  try {
    const firebaseAdmin = getAdminApp();
    let authCtx = null;
    try {
      authCtx = await getOptionalAuth(event);
    } catch {
      return json(401, { error: 'Invalid or expired authorization token' });
    }

    const { paymentForUserId, email, studentSnapshot } = JSON.parse(event.body || '{}');
    let student = null;

    if (authCtx) {
      const targetUserId = paymentForUserId || authCtx.decodedToken.uid;
      if (targetUserId !== authCtx.decodedToken.uid && !(await isAdminUser(authCtx.decodedToken))) {
        return json(403, { error: 'You are not allowed to pay for this student' });
      }
      try {
        const snap = await firebaseAdmin.firestore().collection('users').doc(targetUserId).get();
        if (snap.exists) student = { uid: snap.id, ...(snap.data() || {}) };
      } catch (err) {
        if (!isFirebaseAdminAuthError(err)) throw err;
        const restDoc = await fetchDocViaRest('users', targetUserId, authCtx.rawToken);
        if (restDoc) {
          student = { uid: restDoc.id, ...restDoc.data };
        } else if (studentSnapshot && studentSnapshot.uid === targetUserId) {
          student = studentSnapshot;
        }
      }
    } else if (email && typeof email === 'string') {
      const cleanEmail = email.trim().toLowerCase();
      try {
        const q = await firebaseAdmin
          .firestore()
          .collection('users')
          .where('email', '==', cleanEmail)
          .limit(1)
          .get();
        if (!q.empty) {
          student = { uid: q.docs[0].id, ...(q.docs[0].data() || {}) };
        }
      } catch (err) {
        if (!isFirebaseAdminAuthError(err)) throw err;
        const restDoc = await findStudentByEmailViaRest(cleanEmail);
        if (restDoc) {
          student = { uid: restDoc.id, ...restDoc.data };
        } else if (studentSnapshot && String(studentSnapshot.email || '').toLowerCase() === cleanEmail) {
          student = studentSnapshot;
        }
      }
    } else {
      return json(401, { error: 'Missing authorization token or student email' });
    }

    if (!student) {
      return json(404, { error: 'Student record not found' });
    }

    const isRejected = student.paymentStatus === 'rejected' || student.isPaid === false;
    if (
      (student.isPaid === true || student.hasPaid === true || student.paymentStatus === 'success') &&
      !isRejected
    ) {
      return json(409, { error: 'Student payment is already verified' });
    }

    const amount = await resolveCollegeFee(firebaseAdmin, student.college, student.paymentAmount);
    const config = await getHdfcConfig();
    assertHdfcConfig(config);

    const orderId = generateHdfcOrderId(student.uid);
    const cleanUid = String(student.uid || '').replace(/[^a-zA-Z0-9]/g, '');
    const customerId = `CUST${cleanUid}`.slice(0, 36);
    const amountStr = Number(amount).toFixed(2);

    const safeOrigin = resolveSafeAppOrigin(event.headers, event.headers?.['x-forwarded-proto'] || 'https');
    const returnUrl = `${safeOrigin}/payment/callback?order_id=${orderId}`;

    const authHeader = 'Basic ' + Buffer.from(config.apiKey + ':').toString('base64');
    const cleanPhone =
      String(student.contactNumber || '')
        .replace(/[^0-9]/g, '')
        .slice(-10) || '9876543210';
    const nameParts = String(student.fullName || 'Student')
      .trim()
      .split(/\s+/);
    const firstName = nameParts[0] || 'Student';
    const lastName = nameParts.slice(1).join(' ') || 'Candidate';

    const sessionPayload = {
      order_id: orderId,
      amount: amountStr,
      currency: 'INR',
      customer_id: customerId,
      customer_email: student.email || 'student@ppointern.in',
      customer_phone: cleanPhone.length === 10 ? cleanPhone : '9876543210',
      payment_page_client_id: config.paymentPageClientId,
      action: 'paymentPage',
      return_url: returnUrl,
      description: 'Internship Registration Fee',
      first_name: firstName,
      last_name: lastName,
    };

    const sessionEndpoint = `${config.baseUrl}/session`;
    const response = await fetch(sessionEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-merchantid': config.merchantId,
        Authorization: authHeader,
      },
      body: JSON.stringify(sessionPayload),
    });

    const responseText = await response.text();
    let sessionData;
    try {
      sessionData = JSON.parse(responseText);
    } catch {
      throw new Error(
        `HDFC Gateway returned invalid response (${response.status}): ${responseText.slice(0, 200)}`
      );
    }

    if (!response.ok) {
      console.error('HDFC Session Error:', response.status, sessionData);
      throw new Error(
        sessionData?.error_message ||
          sessionData?.message ||
          sessionData?.details ||
          'Failed to create payment session with HDFC'
      );
    }

    const paymentUrl = sessionData.payment_links?.web || null;
    const createdAt = new Date().toISOString();
    const orderRecord = {
      userId: student.uid,
      studentName: student.fullName || '',
      studentEmail: student.email || '',
      college: student.college || '',
      amount,
      amountPaise: Math.round(amount * 100),
      currency: 'INR',
      status: 'created',
      gateway: 'hdfc',
      orderId,
      hdfcOrderId: orderId,
      hdfcSessionId: sessionData.id || null,
      razorpayOrderId: orderId,
      paymentUrl,
      sessionData,
      requestedBy: authCtx?.decodedToken?.uid || student.uid,
      createdAt,
    };

    try {
      await firebaseAdmin.firestore().collection('paymentOrders').doc(orderId).set(orderRecord);
    } catch (err) {
      if (!isFirebaseAdminAuthError(err)) throw err;
      console.warn(`[HDFC] paymentOrders Firestore write skipped (revoked/missing key) for ${orderId}`);
    }

    const orderToken = signOrderToken(
      {
        orderId,
        userId: student.uid,
        studentName: student.fullName || '',
        studentEmail: student.email || '',
        college: student.college || '',
        amount,
      },
      config.apiKey
    );

    return json(200, {
      status: 'success',
      id: orderId,
      orderId,
      orderToken,
      amount,
      currency: 'INR',
      paymentUrl,
      sdkPayload: sessionData.sdk_payload || null,
    });
  } catch (error) {
    console.error('Payment order creation error:', error);
    return json(error?.statusCode || 500, {
      error: 'Could not create payment order',
      details: formatFirebaseAdminError(error, error?.message || 'Unknown error'),
    });
  }
};
