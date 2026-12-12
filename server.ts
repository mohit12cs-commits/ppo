import './server/load-env';
import express from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import Razorpay from 'razorpay';
import nodemailer from 'nodemailer';
import {
  assertHdfcConfig,
  assertHdfcPaymentMatchesOrder,
  checkHdfcOrderStatus,
  fetchDocViaRest,
  findPaymentOrder,
  findStudentByEmailViaRest,
  formatFirebaseAdminError,
  generateHdfcOrderId,
  getAdminApp,
  getDecodedTokenFromRequest,
  getHdfcConfig,
  getOrderReferenceCandidates,
  isAdminDecodedToken,
  isFirebaseAdminAuthError,
  isHdfcTerminalFailureStatus,
  isHdfcUatConfig,
  listPendingLocalOrders,
  markHdfcPaymentFailed,
  markHdfcPaymentSuccess,
  maskKey,
  resolveCollegeFee,
  resolveSafeAppOrigin,
  savePaymentOrderRecord,
  signOrderToken,
  verifyOrderToken,
} from './server/hdfc';

const app = express();
const PORT = Number(process.env.PORT) || 5000;

function cleanEnvValue(value?: string): string {
  return String(value || '')
    .trim()
    .replace(/,$/, '')
    .replace(/^['"]|['"]$/g, '')
    .replace(/,$/, '')
    .trim();
}

function getConfiguredAppUrl(): string {
  for (const raw of [process.env.VITE_APP_URL, process.env.APP_URL, process.env.URL]) {
    const candidate = cleanEnvValue(raw);
    if (candidate && /^https?:\/\//i.test(candidate)) {
      return candidate.replace(/\/+$/, '');
    }
  }
  return 'http://localhost:5173';
}

app.set('trust proxy', 1);

app.use((req, res, next) => {
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (req.path.startsWith('/api/') || req.path.startsWith('/payment/')) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  }
  next();
});

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ limit: '10mb', extended: true }));

function getRazorpayInstance(): Razorpay | null {
  const keyId = cleanEnvValue(process.env.RAZORPAY_KEY_ID || process.env.VITE_RAZORPAY_KEY_ID);
  const keySecret = cleanEnvValue(process.env.RAZORPAY_KEY_SECRET);
  if (!keyId || !keySecret || keyId.includes('YourKeyIdHere') || keySecret.includes('YourRazorpaySecretHere')) {
    return null;
  }
  return new Razorpay({
    key_id: keyId,
    key_secret: keySecret,
  });
}

let cachedSmtpKey = '';
let cachedSmtpTransporter: nodemailer.Transporter | null = null;

function getSmtpTransporter(): nodemailer.Transporter {
  const host = cleanEnvValue(process.env.SMTP_HOST || process.env.MAIL_HOST) || 'smtp.gmail.com';
  const port = Number(cleanEnvValue(process.env.SMTP_PORT || process.env.MAIL_PORT) || 465);
  const user = cleanEnvValue(process.env.SMTP_USER || process.env.MAIL_USER);
  const pass = cleanEnvValue(process.env.SMTP_PASS || process.env.MAIL_PASS);
  if (!user || !pass) {
    throw new Error('SMTP credentials (SMTP_USER / SMTP_PASS) are not configured in environment.');
  }
  const cacheKey = `${host}|${port}|${user}|${pass}`;
  if (!cachedSmtpTransporter || cachedSmtpKey !== cacheKey) {
    cachedSmtpTransporter = nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      auth: { user, pass },
    });
    cachedSmtpKey = cacheKey;
  }
  return cachedSmtpTransporter;
}

function getCurrentMailFrom(): string {
  const configured = cleanEnvValue(process.env.MAIL_FROM);
  if (configured) return configured;
  const smtpUser = cleanEnvValue(process.env.SMTP_USER || process.env.MAIL_USER);
  const brand = cleanEnvValue(process.env.VITE_APP_NAME) || 'InternMitra';
  return smtpUser ? `${brand} <${smtpUser}>` : 'InternMitra <no-reply@ppu.nhrpo.in>';
}

function getDynamicCompanyName(customName?: string): string {
  if (customName && customName.trim()) return customName.trim();
  const raw = cleanEnvValue(process.env.MAIL_FROM);
  const match = raw.match(/^"?([^"<@]+)"?\s*</) || raw.match(/^([^<@]+)/);
  if (match && match[1].trim()) {
    return match[1].trim();
  }
  return cleanEnvValue(process.env.VITE_APP_NAME) || 'InternMitra';
}

async function sendPaymentConfirmedEmail(
  student: any,
  paymentId: string,
  orderId: string,
  amount: number
) {
  if (!student?.email) return { skipped: true, reason: 'missing_email' };
  const companyName = getDynamicCompanyName();
  const appUrl = getConfiguredAppUrl();

  const info = await getSmtpTransporter().sendMail({
    from: getCurrentMailFrom(),
    to: student.email,
    subject: `Payment Verified & Enrollment Active - ${companyName}`,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden; background-color: #ffffff;">
        <div style="background: linear-gradient(135deg, #4f46e5, #06b6d4); padding: 28px; text-align: center; color: #ffffff;">
          <h1 style="margin: 0; font-size: 22px; font-weight: bold;">${companyName}</h1>
          <p style="margin: 6px 0 0; font-size: 13px; opacity: 0.9;">Payment Confirmation & Enrollment Receipt</p>
        </div>
        <div style="padding: 28px; color: #334155; line-height: 1.6;">
          <p style="font-size: 15px; font-weight: bold; color: #0f172a; margin-top: 0;">Dear ${student.fullName || 'Student'},</p>
          <p style="font-size: 14px;">Your institutional internship fee payment of <strong>INR ${Number(amount).toLocaleString('en-IN')}</strong> has been verified via <strong>HDFC Bank SmartGateway</strong>.</p>
          <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 16px; margin: 18px 0; font-size: 13px;">
            <p style="margin: 4px 0;"><strong>Order ID:</strong> ${orderId}</p>
            <p style="margin: 4px 0;"><strong>Transaction ID:</strong> ${paymentId}</p>
            <p style="margin: 4px 0;"><strong>College:</strong> ${student.college || 'N/A'}</p>
            <p style="margin: 4px 0;"><strong>Internship Track:</strong> ${student.internshipDomain || 'Industry Program'}</p>
          </div>
          <p style="font-size: 13px; color: #475569;">You can now log in to your Student Dashboard to download your Official Offer Letter (PDF) and Verified Payment Receipt.</p>
          <div style="text-align: center; margin: 24px 0 10px;">
            <a href="${appUrl}/login" style="background-color: #4f46e5; color: #ffffff; padding: 12px 28px; text-decoration: none; border-radius: 8px; font-weight: bold; font-size: 14px; display: inline-block;">
              Access Student Dashboard
            </a>
          </div>
        </div>
      </div>
    `,
  });

  return { sent: true, messageId: info.messageId };
}

// Brand configuration endpoint
app.get('/api/config/brand', (_req, res) => {
  res.json({
    companyName: getDynamicCompanyName(),
    mailFrom: getCurrentMailFrom(),
  });
});

// 1. Welcome / Registration Email endpoint
app.post('/api/send-welcome-email', async (req, res) => {
  try {
    const { studentName, email, rollNo, college, domain, companyName: customCompany } = req.body;
    const companyName = getDynamicCompanyName(customCompany);
    const activeMailFrom = getCurrentMailFrom();

    if (!email) {
      return res.status(400).json({ error: 'Recipient email is required' });
    }

    const mailOptions = {
      from: activeMailFrom,
      to: email,
      subject: `Registration Confirmed - 120-Hour Internship Program | ${companyName}`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden; background-color: #ffffff;">
          <div style="background: linear-gradient(135deg, #4f46e5, #06b6d4); padding: 30px; text-align: center; color: #ffffff;">
            <h1 style="margin: 0; font-size: 24px; font-weight: bold; letter-spacing: -0.5px;">${companyName}</h1>
            <p style="margin: 6px 0 0; font-size: 13px; opacity: 0.9;">NEP-2020 Aligned Industrial Internship Portal</p>
          </div>
          
          <div style="padding: 30px; color: #334155; line-height: 1.6;">
            <p style="font-size: 16px; font-weight: bold; color: #0f172a; margin-top: 0;">Dear ${studentName || 'Student'},</p>
            <p style="font-size: 14px;">Congratulations! Your registration for the <strong>NEP-2020 Compliant 120-Hour Industrial Internship Program</strong> at <strong>${companyName}</strong> has been successfully confirmed.</p>
            
            <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 18px; margin: 20px 0;">
              <h3 style="margin: 0 0 12px; font-size: 13px; text-transform: uppercase; letter-spacing: 0.5px; color: #4f46e5;">Your Enrolled Particulars</h3>
              <table style="width: 100%; font-size: 13px; border-collapse: collapse;">
                <tr>
                  <td style="padding: 4px 0; color: #64748b; width: 40%;">Candidate Name:</td>
                  <td style="padding: 4px 0; font-weight: bold; color: #0f172a;">${studentName}</td>
                </tr>
                <tr>
                  <td style="padding: 4px 0; color: #64748b;">University Roll / Reg No:</td>
                  <td style="padding: 4px 0; font-weight: bold; color: #0f172a;">${rollNo || 'N/A'}</td>
                </tr>
                <tr>
                  <td style="padding: 4px 0; color: #64748b;">Affiliated College:</td>
                  <td style="padding: 4px 0; font-weight: bold; color: #0f172a;">${college || 'N/A'}</td>
                </tr>
                <tr>
                  <td style="padding: 4px 0; color: #64748b;">Internship Track:</td>
                  <td style="padding: 4px 0; font-weight: bold; color: #4f46e5;">${domain || 'Industry Program'}</td>
                </tr>
                <tr>
                  <td style="padding: 4px 0; color: #64748b;">Portal Login ID:</td>
                  <td style="padding: 4px 0; font-weight: bold; color: #0f172a;">${email}</td>
                </tr>
              </table>
            </div>

            <p style="font-size: 13px; color: #475569;">
              You can now log in to your student dashboard anytime using your registered email/roll number and password to access and download your <strong>Official Offer Letter (PDF)</strong> and <strong>Verified Payment Slip</strong>.
            </p>

            <div style="text-align: center; margin: 28px 0 10px;">
              <a href="${getConfiguredAppUrl()}/login" style="background-color: #4f46e5; color: #ffffff; padding: 12px 28px; text-decoration: none; border-radius: 8px; font-weight: bold; font-size: 14px; display: inline-block;">
                Access Student Dashboard
              </a>
            </div>
          </div>

          <div style="background-color: #f1f5f9; padding: 16px; text-align: center; font-size: 11px; color: #94a3b8; border-top: 1px solid #e2e8f0;">
            <p style="margin: 0;">© ${new Date().getFullYear()} ${companyName}. All rights reserved.</p>
            <p style="margin: 4px 0 0;">Need assistance? Reply directly to this email or contact support.</p>
          </div>
        </div>
      `,
    };

    const info = await getSmtpTransporter().sendMail(mailOptions);
    console.log(`Welcome email dispatched successfully to ${email} (Message ID: ${info.messageId}) [Brand: ${companyName}]`);
    return res.json({ success: true, messageId: info.messageId, companyName });
  } catch (err: any) {
    console.error('Error sending welcome email:', err);
    return res.status(500).json({ success: false, error: err.message || 'Failed to dispatch email' });
  }
});

// 2. Admin HDFC Payment Settings (GET / POST / PATCH)
app.get('/api/admin/payment-settings', async (req, res) => {
  try {
    const authCtx = await getDecodedTokenFromRequest(req);
    if (!authCtx) {
      return res.status(401).json({ error: 'Missing admin authorization token' });
    }
    if (!(await isAdminDecodedToken(authCtx.decoded))) {
      return res.status(403).json({ error: 'Only admins can view payment gateway settings' });
    }

    const config = await getHdfcConfig();
    return res.json({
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
  } catch (error: any) {
    console.error('Payment settings load error:', error);
    return res.status(500).json({
      error: 'Unable to load payment settings',
      details: formatFirebaseAdminError(error, 'Unknown error'),
    });
  }
});

async function handleSavePaymentSettings(req: express.Request, res: express.Response) {
  try {
    const authCtx = await getDecodedTokenFromRequest(req);
    if (!authCtx) {
      return res.status(401).json({ error: 'Missing admin authorization token' });
    }
    if (!(await isAdminDecodedToken(authCtx.decoded))) {
      return res.status(403).json({ error: 'Only admins can update payment gateway settings' });
    }

    const { merchantId, paymentPageClientId, baseUrl, apiKey, responseKey } = req.body || {};
    if (!merchantId || typeof merchantId !== 'string' || !merchantId.trim()) {
      return res.status(400).json({ error: 'Enter a valid HDFC Merchant ID' });
    }

    const fbAdmin = getAdminApp();
    const settingsRef = fbAdmin.firestore().collection('privateSettings').doc('hdfc');
    const snap = await settingsRef.get();
    const existingData = snap.exists ? snap.data() || {} : {};

    const payload: Record<string, any> = {
      merchantId: merchantId.trim(),
      paymentPageClientId: (paymentPageClientId || 'hdfcmaster').trim(),
      baseUrl: (baseUrl || 'https://smartgateway.hdfcuat.bank.in').trim().replace(/\/+$/, ''),
      updatedAt: new Date().toISOString(),
      updatedBy: authCtx.decoded.uid,
      updatedByEmail: authCtx.decoded.email || '',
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

    return res.json({
      status: 'success',
      merchantId: payload.merchantId,
      paymentPageClientId: payload.paymentPageClientId,
      baseUrl: payload.baseUrl,
      apiKeyMasked: maskKey(payload.apiKey || ''),
      responseKeyMasked: maskKey(payload.responseKey || ''),
      updatedAt: payload.updatedAt,
      source: 'database',
    });
  } catch (error: any) {
    console.error('Payment settings save error:', error);
    return res.status(500).json({
      error: 'Unable to save payment settings',
      details: formatFirebaseAdminError(error, 'Unknown error'),
    });
  }
}

app.post('/api/admin/payment-settings', handleSavePaymentSettings);
app.patch('/api/admin/payment-settings', handleSavePaymentSettings);

// 3. Create HDFC SmartGateway Payment Order & Session
app.post('/api/payment/order', async (req, res) => {
  try {
    const fbAdmin = getAdminApp();
    let authCtx: { decoded: any; rawToken: string } | null = null;
    try {
      authCtx = await getDecodedTokenFromRequest(req);
    } catch {
      return res.status(401).json({ error: 'Invalid or expired authorization token' });
    }

    const { paymentForUserId, email, studentSnapshot } = req.body || {};
    let student: any = null;

    if (authCtx) {
      const targetUserId = paymentForUserId || authCtx.decoded.uid;
      if (targetUserId !== authCtx.decoded.uid && !(await isAdminDecodedToken(authCtx.decoded))) {
        return res.status(403).json({ error: 'You are not allowed to pay for this student' });
      }
      try {
        const snap = await fbAdmin.firestore().collection('users').doc(targetUserId).get();
        if (snap.exists) {
          student = { uid: snap.id, ...(snap.data() || {}) };
        }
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
        const q = await fbAdmin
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
      return res.status(401).json({ error: 'Missing authorization token or student email' });
    }

    if (!student) {
      return res.status(404).json({ error: 'Student record not found' });
    }

    const isRejected = student.paymentStatus === 'rejected' || student.isPaid === false;
    if (
      (student.isPaid === true || student.hasPaid === true || student.paymentStatus === 'success') &&
      !isRejected
    ) {
      return res.status(409).json({ error: 'Student payment is already verified' });
    }

    const amount = await resolveCollegeFee(student.college, student.paymentAmount);
    const config = await getHdfcConfig();
    assertHdfcConfig(config);

    const orderId = generateHdfcOrderId(student.uid);
    const cleanUid = String(student.uid || '').replace(/[^a-zA-Z0-9]/g, '');
    const customerId = `CUST${cleanUid}`.slice(0, 36);
    const amountStr = Number(amount).toFixed(2);

    const safeOrigin = resolveSafeAppOrigin(req);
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
    let sessionData: any;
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

    await savePaymentOrderRecord({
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
      requestedBy: authCtx?.decoded?.uid || student.uid,
      createdAt,
    });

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

    return res.json({
      status: 'success',
      id: orderId,
      orderId,
      orderToken,
      amount,
      currency: 'INR',
      paymentUrl,
      sdkPayload: sessionData.sdk_payload || null,
    });
  } catch (err: any) {
    console.error('HDFC Order Error:', err);
    return res.status(err?.statusCode || 500).json({
      error: 'Error creating HDFC payment order',
      details: formatFirebaseAdminError(err, err?.description || 'Unknown error'),
    });
  }
});

// 4. HDFC SmartGateway Browser Return Callback (GET & POST)
app.all('/payment/callback', async (req, res) => {
  try {
    const body = req.body || {};
    const query = req.query || {};

    const callbackReferences = [body.order_id, body.orderId, query.order_id, query.orderId]
      .flatMap((value) => (Array.isArray(value) ? value : [value]))
      .filter((value): value is string => typeof value === 'string' && Boolean(value));

    const orderId =
      callbackReferences
        .map((value) =>
          getOrderReferenceCandidates(value).find((candidate) => /^IM[A-Z0-9]{8,}$/i.test(candidate))
        )
        .find(Boolean) || callbackReferences[0];

    const status = body.status || query.status;
    const statusId = body.status_id || query.status_id;

    const params = new URLSearchParams();
    if (orderId) params.set('order_id', String(orderId).replace(/[^a-zA-Z0-9_-]/g, ''));
    if (status) params.set('status', String(status).slice(0, 40));
    if (statusId) params.set('status_id', String(statusId).slice(0, 20));

    if (orderId) {
      try {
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
              await markHdfcPaymentSuccess(
                orderData,
                paymentObj,
                'hdfc_browser_callback',
                sendPaymentConfirmedEmail
              );
              console.log(`[Payment Callback] Proactively reconciled order ${resolvedOrderId} as SUCCESS`);
            } else {
              await markHdfcPaymentFailed(orderData, hdfcOrder, 'hdfc_browser_callback');
            }
          }
        }
      } catch (verErr) {
        console.warn('[Payment Callback] Proactive verification attempt failed:', verErr);
      }
    }

    const redirectUrl = `/payment/verify?${params.toString()}`;
    const escapedRedirectUrl = redirectUrl.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

    if (req.xhr || req.headers.accept?.includes('application/json')) {
      return res.json({ status: 'ok', redirectUrl, orderId });
    }

    res.setHeader('Location', redirectUrl);
    return res.status(303).send(`<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta http-equiv="refresh" content="0;url=${escapedRedirectUrl}" />
    <title>Redirecting to Payment Verification...</title>
  </head>
  <body style="font-family:sans-serif;text-align:center;padding:40px;color:#1e293b;">
    <h2>Processing Payment...</h2>
    <p>Please wait while we redirect you to payment verification.</p>
    <p><a href="${escapedRedirectUrl}">Click here if you are not redirected automatically</a></p>
    <script>
      try {
        if (window.top && window.top !== window) {
          window.top.location.href = ${JSON.stringify(redirectUrl)};
        } else {
          window.location.replace(${JSON.stringify(redirectUrl)});
        }
      } catch (e) {
        window.location.href = ${JSON.stringify(redirectUrl)};
      }
    </script>
  </body>
</html>`);
  } catch (error) {
    console.error('[Payment Callback Error]:', error);
    return res.redirect(303, '/payment/verify');
  }
});

// 5. Verify Payment Endpoint (HDFC SmartGateway primary + legacy Razorpay fallback)
app.post('/api/payment/verify', async (req, res) => {
  try {
    let authCtx: { decoded: any; rawToken: string } | null = null;
    try {
      authCtx = await getDecodedTokenFromRequest(req);
    } catch {
      // Allow unauthenticated bank verification after redirect if HDFC confirms CHARGED
    }

    const body = req.body || {};
    const orderReference =
      body.order_id ||
      body.orderId ||
      body.hdfc_order_id ||
      body.txn_id ||
      body.transaction_id ||
      body.razorpay_order_id ||
      body.id;
    const paymentId = body.payment_id || body.paymentId || body.razorpay_payment_id;

    // Legacy Razorpay direct check
    if (body.razorpay_order_id && body.razorpay_payment_id && body.razorpay_signature && !String(orderReference || '').startsWith('IM')) {
      if (!razorpayKeySecret) {
        return res.json({ verified: true, status: 'success', mock: true });
      }
      const expectedSignature = crypto
        .createHmac('sha256', razorpayKeySecret)
        .update(`${body.razorpay_order_id}|${body.razorpay_payment_id}`)
        .digest('hex');

      if (expectedSignature === body.razorpay_signature) {
        return res.json({ verified: true, status: 'success' });
      }
      return res.status(400).json({ verified: false, status: 'failure', error: 'Invalid HMAC signature' });
    }

    if (!orderReference) {
      return res.status(400).json({
        status: 'failure',
        message: 'Missing order identifier for verification',
      });
    }

    const hdfcConfig = await getHdfcConfig();
    const orderSnap = await findPaymentOrder(String(orderReference));
    let orderData: Record<string, any> | null = orderSnap?.data || null;
    let orderId = orderData?.orderId || orderData?.hdfcOrderId || orderSnap?.id;

    if (!orderData && body.orderToken) {
      const tokenPayload = verifyOrderToken(body.orderToken, hdfcConfig.apiKey);
      const candidates = getOrderReferenceCandidates(String(orderReference));
      if (tokenPayload && candidates.includes(tokenPayload.orderId)) {
        orderData = tokenPayload;
        orderId = tokenPayload.orderId;
      }
    }

    if (!orderData || !orderId) {
      return res.status(404).json({ status: 'failure', message: 'Payment order not found' });
    }

    if (authCtx) {
      const isOwnPayment = orderData.userId === authCtx.decoded.uid;
      const isAdmin = await isAdminDecodedToken(authCtx.decoded);
      if (!isOwnPayment && !isAdmin) {
        return res.status(403).json({
          status: 'failure',
          message: 'You are not allowed to verify this payment',
        });
      }
    }

    if (orderData.status === 'success') {
      return res.json({
        status: 'success',
        persistedByServer: Boolean(orderSnap?.fromFirestore),
        userId: orderData.userId,
        studentName: orderData.studentName || '',
        studentEmail: orderData.studentEmail || '',
        college: orderData.college || '',
        orderId,
        paymentId: orderData.paymentId || orderData.hdfcPaymentId || orderData.razorpayPaymentId || orderId,
        amount: orderData.amount,
        amountFormatted: Number(orderData.amount || 0).toFixed(2),
        currency: orderData.currency || 'INR',
        gatewayStatus: orderData.gatewayStatus || 'CHARGED',
        message: 'Payment verified successfully with HDFC Bank SmartGateway.',
      });
    }

    const hdfcOrder = await checkHdfcOrderStatus(hdfcConfig, orderId);
    const status = String(hdfcOrder?.status || '').toUpperCase();

    if (status !== 'CHARGED') {
      await markHdfcPaymentFailed(orderData, hdfcOrder, authCtx?.decoded?.uid || 'hdfc_callback');
      return res.status(400).json({
        status: 'failure',
        orderId,
        amount: orderData.amount,
        amountFormatted: Number(orderData.amount || 0).toFixed(2),
        currency: orderData.currency || 'INR',
        message: `Payment status is ${status || 'PENDING'}. Payment not yet charged.`,
        gatewayStatus: status,
      });
    }

    assertHdfcPaymentMatchesOrder(orderData, hdfcOrder);

    const verifiedPaymentId = String(hdfcOrder.id || hdfcOrder.txn_id || paymentId || orderId);
    const paymentObj = {
      id: verifiedPaymentId,
      order_id: orderId,
      amount: hdfcOrder.amount || orderData.amount,
      currency: hdfcOrder.currency || 'INR',
      ...hdfcOrder,
    };

    const result = await markHdfcPaymentSuccess(
      orderData,
      paymentObj,
      authCtx?.decoded?.uid || 'hdfc_callback',
      sendPaymentConfirmedEmail
    );

    return res.json({
      status: 'success',
      persistedByServer: result.persistedByServer,
      userId: orderData.userId,
      studentName: orderData.studentName || '',
      studentEmail: orderData.studentEmail || '',
      college: orderData.college || '',
      orderId: hdfcOrder.order_id || orderId,
      paymentId: verifiedPaymentId,
      amount: hdfcOrder.amount || orderData.amount,
      amountFormatted: Number(hdfcOrder.amount || orderData.amount || 0).toFixed(2),
      currency: hdfcOrder.currency || 'INR',
      gatewayStatus: 'CHARGED',
      message: 'Payment verified successfully with HDFC Bank SmartGateway.',
      email: result.emailResult,
      emailError: result.emailError,
    });
  } catch (err: any) {
    console.error('Error verifying payment:', err);
    return res.status(err?.statusCode || 500).json({
      status: 'failure',
      message: formatFirebaseAdminError(err, 'Internal verification error'),
    });
  }
});

// 6. HDFC SmartGateway Webhook
app.post('/api/payment/webhook', async (req, res) => {
  try {
    const payload = req.body || {};
    const hdfcOrderId =
      payload.order_id ||
      payload.orderId ||
      payload.content?.order?.order_id ||
      payload.data?.order_id ||
      payload.data?.orderId;

    if (!hdfcOrderId) {
      return res.json({ status: 'unhandled_event' });
    }

    const orderSnap = await findPaymentOrder(String(hdfcOrderId));
    if (!orderSnap) {
      return res.json({ status: 'ignored', reason: 'order_not_found' });
    }

    const orderData = orderSnap.data;
    const orderId = orderData.orderId || orderData.hdfcOrderId || orderSnap.id;

    if (orderData.status === 'success') {
      return res.json({ status: 'already_verified' });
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
      const result = await markHdfcPaymentSuccess(
        orderData,
        paymentObj,
        'hdfc_webhook',
        sendPaymentConfirmedEmail
      );
      return res.json({ status: 'success', result });
    }

    await markHdfcPaymentFailed(orderData, hdfcOrder, 'hdfc_webhook');
    return res.json({ status: 'pending_or_failed', gatewayStatus: hdfcOrder?.status });
  } catch (err: any) {
    console.error('Webhook processing error:', err);
    return res.status(500).json({
      error: 'Webhook processing failed',
      details: formatFirebaseAdminError(err, 'Unknown error'),
    });
  }
});

// 7. Reconcile / Sync Payments Endpoint
async function reconcilePendingOrders(limitCount: number, verifiedBy: string) {
  const hdfcConfig = await getHdfcConfig();
  let ordersToCheck: Array<Record<string, any>> = [];

  try {
    const fbAdmin = getAdminApp();
    const snapshot = await fbAdmin
      .firestore()
      .collection('paymentOrders')
      .orderBy('createdAt', 'desc')
      .limit(limitCount)
      .get();
    ordersToCheck = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch (err) {
    if (!isFirebaseAdminAuthError(err)) throw err;
    ordersToCheck = await listPendingLocalOrders();
  }

  let checked = 0;
  let updated = 0;
  const syncedItems: any[] = [];
  const failures: { orderId: string; message: string }[] = [];

  for (const orderData of ordersToCheck) {
    checked += 1;
    const orderStatus = String(orderData.status || 'created');
    if (orderStatus === 'success' || orderStatus === 'failed' || orderStatus === 'expired') {
      continue;
    }

    const orderId = orderData.orderId || orderData.hdfcOrderId || orderData.id;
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
        await markHdfcPaymentSuccess(orderData, paymentObj, verifiedBy, sendPaymentConfirmedEmail);
        updated += 1;
        syncedItems.push(paymentObj);
      } else if (isHdfcTerminalFailureStatus(status)) {
        await markHdfcPaymentFailed(orderData, hdfcOrder, verifiedBy);
      }
    } catch (error: any) {
      failures.push({
        orderId,
        message: error?.message || 'Unknown reconciliation error',
      });
    }
  }

  return { checked, updated, syncedItems, failures };
}

app.post('/api/payment/reconcile', async (req, res) => {
  try {
    const authCtx = await getDecodedTokenFromRequest(req);
    if (!authCtx || !(await isAdminDecodedToken(authCtx.decoded))) {
      return res.status(403).json({ error: 'Only admins can reconcile payments' });
    }

    const result = await reconcilePendingOrders(100, authCtx.decoded.uid);
    return res.json({ status: 'success', ...result });
  } catch (err: any) {
    console.error('Payment reconcile error:', err);
    return res.status(err?.statusCode || 500).json({
      status: 'error',
      message: formatFirebaseAdminError(err, 'Unable to reconcile payments'),
    });
  }
});

app.get('/api/payment/sync', async (req, res) => {
  try {
    const count = Math.min(Number(req.query.count) || 100, 100);
    const result = await reconcilePendingOrders(count, 'admin_sync');

    let razorpayItems: any[] = [];
    const razorpayInstance = getRazorpayInstance();
    if (razorpayInstance) {
      try {
        const response = await razorpayInstance.payments.all({ count });
        razorpayItems = response.items || [];
      } catch {
        // Optional legacy Razorpay sync
      }
    }

    const items = [...result.syncedItems, ...razorpayItems];
    return res.json({
      success: true,
      status: 'success',
      checked: result.checked,
      updated: result.updated,
      count: items.length,
      items,
      failures: result.failures,
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    console.error('Payment sync error:', err);
    return res.status(500).json({ error: err?.message || 'Failed to sync payments' });
  }
});

// 8. Admin Change Student Password & Dispatch Notification
app.post('/api/admin/change-student-password', async (req, res) => {
  try {
    const { studentEmail, studentName, newPassword } = req.body;

    if (!studentEmail || !newPassword) {
      return res.status(400).json({ error: 'Student email and new password are required' });
    }

    if (newPassword.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters long' });
    }

    const companyName = getDynamicCompanyName(req.body.companyName);
    try {
      await getSmtpTransporter().sendMail({
        from: getCurrentMailFrom(),
        to: studentEmail,
        subject: `Your ${companyName} Portal Password Has Been Updated`,
        html: `
          <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden; background-color: #ffffff;">
            <div style="background: linear-gradient(135deg, #4f46e5, #06b6d4); padding: 25px; text-align: center; color: #ffffff;">
              <h2 style="margin: 0; font-size: 22px;">${companyName}</h2>
              <p style="margin: 4px 0 0; font-size: 13px; opacity: 0.9;">Account Security Notice</p>
            </div>
            <div style="padding: 25px; color: #334155; line-height: 1.6;">
              <p style="font-size: 15px; font-weight: bold; color: #0f172a;">Dear ${studentName || 'Student'},</p>
              <p style="font-size: 13px;">Your portal account password has been updated by the system administrator. Here are your updated credentials:</p>
              <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 16px; margin: 16px 0;">
                <p style="margin: 4px 0; font-size: 13px;"><strong>Login ID / Email:</strong> ${studentEmail}</p>
                <p style="margin: 4px 0; font-size: 13px;"><strong>New Secret Password:</strong> <code style="background: #e0e7ff; color: #4338ca; padding: 2px 6px; border-radius: 4px; font-weight: bold;">${newPassword}</code></p>
              </div>
              <p style="font-size: 12px; color: #64748b;">You can now use this password to sign in and access your student dashboard, Offer Letter, and learning modules.</p>
              <div style="text-align: center; margin: 24px 0 10px;">
                <a href="${getConfiguredAppUrl()}/login" style="background-color: #4f46e5; color: #ffffff; padding: 10px 24px; text-decoration: none; border-radius: 8px; font-weight: bold; font-size: 13px; display: inline-block;">
                  Sign In to Dashboard
                </a>
              </div>
            </div>
            <div style="background-color: #f1f5f9; padding: 12px; text-align: center; font-size: 11px; color: #94a3b8;">
              <p style="margin: 0;">© ${new Date().getFullYear()} ${companyName}. All rights reserved.</p>
            </div>
          </div>
        `,
      });
    } catch (mailErr) {
      console.warn('Password change email dispatch warning:', mailErr);
    }

    return res.json({ success: true, message: 'Password updated and notification dispatched successfully' });
  } catch (err: any) {
    console.error('Change password error:', err);
    return res.status(500).json({ error: err.message || 'Failed to update password' });
  }
});

// 9. Health check
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', service: 'internship-portal-api', timestamp: new Date().toISOString() });
});

// Ensure unmatched /api/* routes return JSON 404 instead of SPA index.html
app.all('/api/{*splat}', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.status(404).json({ ok: false, error: 'API route not found' });
});

// Serve built SPA in standalone production mode
if (!process.env.VITE_DEV_MIDDLEWARE && process.env.NODE_ENV === 'production') {
  const distPath = path.join(process.cwd(), 'dist');
  const setNoCacheHeaders = (res: express.Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  };
  const isStaticAssetRequest = (reqPath: string) =>
    reqPath.startsWith('/assets/') ||
    /\.(js|mjs|cjs|css|map|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|eot|pdf|txt|xml)$/i.test(reqPath);

  if (fs.existsSync(distPath)) {
    app.use(
      express.static(distPath, {
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html')) {
            setNoCacheHeaders(res);
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else {
            res.setHeader('Cache-Control', 'public, max-age=3600');
          }
        },
      })
    );
    app.get('/{*splat}', (req, res) => {
      setNoCacheHeaders(res);
      if (isStaticAssetRequest(req.path)) {
        return res.status(404).type('text/plain').send('Asset not found');
      }
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }
}

export default app;

if (process.env.NODE_ENV !== 'test' && !process.env.VITE_DEV_MIDDLEWARE) {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Backend server listening on port ${PORT}`);
    console.log(
      `[HDFC mode] ${/(?:hdfcuat|sandbox)/i.test(String(process.env.HDFC_BASE_URL || 'https://smartgateway.hdfcuat.bank.in')) ? 'UAT' : 'LIVE'}`
    );
  });
}
