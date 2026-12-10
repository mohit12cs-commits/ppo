const crypto = require('crypto');
const { getAdminApp, isFirebaseAdminAuthError } = require('./firebase-admin');
const {
  assertHdfcChargeCanGrantAccess,
  assertHdfcConfig,
  getHdfcConfig,
  sanitizeHdfcOrderForLog,
} = require('./payment-config');
const { sendPaymentConfirmedEmail } = require('./mailer');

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

function isHdfcTerminalFailureStatus(status) {
  return HDFC_FAILED_STATUSES.has(String(status || '').trim().toUpperCase());
}

function getOrderReferenceCandidates(reference) {
  const value = String(reference || '').trim();
  if (!value) return [];
  const merchantOrderId = value.match(/IM[A-Z0-9]{8,}/i)?.[0];
  return Array.from(new Set([value, merchantOrderId].filter(Boolean)));
}

function signOrderToken(payload, secretKey) {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', String(secretKey)).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyOrderToken(token, secretKey) {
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

async function findPaymentOrder(reference) {
  const candidates = getOrderReferenceCandidates(reference);
  try {
    const firebaseAdmin = getAdminApp();
    const orders = firebaseAdmin.firestore().collection('paymentOrders');

    for (const candidate of candidates) {
      const direct = await orders.doc(candidate).get();
      if (direct.exists) return { id: direct.id, data: direct.data() || {}, fromFirestore: true };
    }

    for (const field of ['orderId', 'hdfcOrderId', 'hdfcSessionId', 'sessionData.id']) {
      for (const candidate of candidates) {
        const matches = await orders.where(field, '==', candidate).limit(1).get();
        if (!matches.empty) {
          return { id: matches.docs[0].id, data: matches.docs[0].data() || {}, fromFirestore: true };
        }
      }
    }
  } catch (err) {
    if (!isFirebaseAdminAuthError(err)) {
      console.warn('[HDFC] findPaymentOrder Firestore warning:', err?.message || err);
    }
  }
  return null;
}

async function checkHdfcOrderStatus(config, orderId) {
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

function assertHdfcPaymentMatchesOrder(orderData, hdfcOrder) {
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

async function markPaymentSuccess(firebaseAdmin, orderData, payment, verifiedBy) {
  const config = await getHdfcConfig();
  assertHdfcChargeCanGrantAccess(config);

  const verifiedAt = new Date().toISOString();
  const orderId = String(orderData.orderId || orderData.hdfcOrderId || payment.order_id);
  const paymentId = String(payment.id || payment.paymentId || payment.txn_id || orderId);
  const sanitizedGatewayResponse = sanitizeHdfcOrderForLog(payment);
  const amountNum = Number(orderData.amount || payment.amount || 1000);

  let persistedByServer = false;
  let userData = {
    fullName: orderData.studentName || '',
    email: orderData.studentEmail || '',
    college: orderData.college || '',
  };

  try {
    const userRef = firebaseAdmin.firestore().collection('users').doc(orderData.userId);
    const paymentRef = firebaseAdmin.firestore().collection('payments').doc(paymentId);
    const orderRef = firebaseAdmin.firestore().collection('paymentOrders').doc(orderId);

    const userSnap = await userRef.get();
    if (userSnap.exists) {
      userData = userSnap.data() || userData;
    }

    const batch = firebaseAdmin.firestore().batch();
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
        const importedSnap = await firebaseAdmin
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
      console.warn('Imported student payment sync error:', importErr);
    }
  } catch (err) {
    if (!isFirebaseAdminAuthError(err)) throw err;
    console.warn('[HDFC] Admin Firestore write skipped (revoked/missing key); client will persist.');
  }

  let emailResult = null;
  let emailError = null;
  if (userData.email && !userData.paymentSuccessEmailSentAt) {
    try {
      emailResult = await sendPaymentConfirmedEmail(userData, paymentId, orderId, amountNum);
      if (persistedByServer) {
        await firebaseAdmin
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
    } catch (err) {
      emailError = err?.message || 'Unknown email error';
      console.warn('Confirmation email warning:', emailError);
    }
  }

  return { persistedByServer, emailResult, emailError };
}

async function markPaymentFailed(firebaseAdmin, orderData, hdfcOrder, checkedBy) {
  const checkedAt = new Date().toISOString();
  const orderId = String(orderData.orderId || orderData.hdfcOrderId || orderData.razorpayOrderId);
  const gatewayStatus = String(hdfcOrder?.status || 'FAILED').toUpperCase();
  const isTerminalFailure = isHdfcTerminalFailureStatus(gatewayStatus);
  const sanitizedGatewayResponse = sanitizeHdfcOrderForLog(hdfcOrder);

  try {
    const orderRef = firebaseAdmin.firestore().collection('paymentOrders').doc(orderId);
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
    const paymentRef = firebaseAdmin.firestore().collection('payments').doc(failedPaymentId);
    const errorMessage =
      hdfcOrder?.error_message || hdfcOrder?.resp_message || `Transaction ${gatewayStatus}`;

    const batch = firebaseAdmin.firestore().batch();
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
      console.warn('markPaymentFailed warning:', err?.message || err);
    }
  }
}

async function reconcilePayments({ limit = 100, verifiedBy = 'admin_sync' } = {}) {
  const firebaseAdmin = getAdminApp();
  const hdfcConfig = await getHdfcConfig();

  let docs = [];
  try {
    const snapshot = await firebaseAdmin
      .firestore()
      .collection('paymentOrders')
      .orderBy('createdAt', 'desc')
      .limit(limit)
      .get();
    docs = snapshot.docs.map((d) => ({ id: d.id, data: d.data(), ref: d.ref }));
  } catch (err) {
    if (isFirebaseAdminAuthError(err)) {
      return { checked: 0, updated: 0, syncedItems: [], failures: [] };
    }
    throw err;
  }

  let checked = 0;
  let updated = 0;
  const syncedItems = [];
  const failures = [];

  for (const orderDoc of docs) {
    checked += 1;
    const orderData = orderDoc.data;
    const orderStatus = String(orderData.status || 'created');
    if (orderStatus === 'success' || orderStatus === 'failed' || orderStatus === 'expired') {
      continue;
    }

    const orderId = orderData.orderId || orderData.hdfcOrderId || orderDoc.id;
    try {
      const hdfcOrder = await checkHdfcOrderStatus(hdfcConfig, orderId);
      const status = String(hdfcOrder?.status || '').toUpperCase();

      if (status === 'CHARGED') {
        assertHdfcPaymentMatchesOrder(orderData, hdfcOrder);
        const paymentObj = {
          id: hdfcOrder.id || hdfcOrder.txn_id || orderId,
          order_id: orderId,
          amount: hdfcOrder.amount || orderData.amount,
          currency: hdfcOrder.currency || 'INR',
          ...hdfcOrder,
        };
        await markPaymentSuccess(firebaseAdmin, orderData, paymentObj, verifiedBy);
        updated += 1;
        syncedItems.push(paymentObj);
      } else if (isHdfcTerminalFailureStatus(status)) {
        await markPaymentFailed(firebaseAdmin, orderData, hdfcOrder, verifiedBy);
      }
    } catch (error) {
      failures.push({
        orderId,
        message: error?.message || 'Unknown reconciliation error',
      });
    }
  }

  return { checked, updated, syncedItems, failures };
}

module.exports = {
  assertHdfcPaymentMatchesOrder,
  checkHdfcOrderStatus,
  findPaymentOrder,
  getOrderReferenceCandidates,
  isHdfcTerminalFailureStatus,
  markPaymentFailed,
  markPaymentSuccess,
  reconcilePayments,
  signOrderToken,
  verifyOrderToken,
};
