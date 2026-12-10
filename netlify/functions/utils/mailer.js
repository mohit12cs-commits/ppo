const nodemailer = require('nodemailer');

function getMailFrom() {
  return (process.env.MAIL_FROM || 'InternMitra <mohit12cs@gmail.com>')
    .replace(/^["']|["']$/g, '')
    .trim();
}

function getDynamicCompanyName(customName) {
  if (customName && String(customName).trim()) return String(customName).trim();
  const raw = (process.env.MAIL_FROM || '').replace(/^["']|["']$/g, '').trim();
  const match = raw.match(/^"?([^"<@]+)"?\s*</) || raw.match(/^([^<@]+)/);
  if (match && match[1].trim()) return match[1].trim();
  return process.env.VITE_APP_NAME || 'InternMitra';
}

function createSmtpTransporter() {
  const host = process.env.SMTP_HOST || 'smtp.gmail.com';
  const port = Number(process.env.SMTP_PORT || 465);
  const user = (process.env.SMTP_USER || 'mohit12cs@gmail.com').replace(/^["']|["']$/g, '').trim();
  const pass = (process.env.SMTP_PASS || 'twrv msap hfua yhcb').replace(/^["']|["']$/g, '').trim();

  return nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass },
    tls: { rejectUnauthorized: false },
  });
}

async function sendEmail({ to, subject, html }) {
  const transporter = createSmtpTransporter();
  return transporter.sendMail({
    from: getMailFrom(),
    to,
    subject,
    html,
  });
}

async function sendPaymentConfirmedEmail(student, paymentId, orderId, amount) {
  if (!student?.email) return { skipped: true, reason: 'missing_email' };
  const companyName = getDynamicCompanyName();
  const appUrl = process.env.URL || process.env.VITE_APP_URL || 'https://ppointern.netlify.app';

  const info = await sendEmail({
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

module.exports = {
  getDynamicCompanyName,
  getMailFrom,
  sendEmail,
  sendPaymentConfirmedEmail,
};
