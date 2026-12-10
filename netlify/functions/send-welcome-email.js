const { json } = require('./utils/firebase-admin');
const { getDynamicCompanyName, sendEmail } = require('./utils/mailer');

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return json(405, { error: 'Method Not Allowed' });
  }

  try {
    const { studentName, email, rollNo, college, domain, companyName: customCompany } = JSON.parse(
      event.body || '{}'
    );
    const companyName = getDynamicCompanyName(customCompany);

    if (!email) {
      return json(400, { error: 'Recipient email is required' });
    }

    const appUrl = process.env.URL || process.env.VITE_APP_URL || 'https://ppointern.netlify.app';
    const info = await sendEmail({
      to: email,
      subject: `Registration Confirmed - 120-Hour Internship Program | ${companyName}`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden; background-color: #ffffff;">
          <div style="background: linear-gradient(135deg, #4f46e5, #06b6d4); padding: 30px; text-align: center; color: #ffffff;">
            <h1 style="margin: 0; font-size: 24px; font-weight: bold;">${companyName}</h1>
            <p style="margin: 6px 0 0; font-size: 13px; opacity: 0.9;">NEP-2020 Aligned Industrial Internship Portal</p>
          </div>
          <div style="padding: 30px; color: #334155; line-height: 1.6;">
            <p style="font-size: 16px; font-weight: bold; color: #0f172a; margin-top: 0;">Dear ${studentName || 'Student'},</p>
            <p style="font-size: 14px;">Congratulations! Your registration for the <strong>NEP-2020 Compliant 120-Hour Industrial Internship Program</strong> at <strong>${companyName}</strong> has been successfully confirmed.</p>
            <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 18px; margin: 20px 0;">
              <h3 style="margin: 0 0 12px; font-size: 13px; text-transform: uppercase; color: #4f46e5;">Your Enrolled Particulars</h3>
              <p style="margin: 4px 0; font-size: 13px;"><strong>Candidate Name:</strong> ${studentName || 'Student'}</p>
              <p style="margin: 4px 0; font-size: 13px;"><strong>University Roll / Reg No:</strong> ${rollNo || 'N/A'}</p>
              <p style="margin: 4px 0; font-size: 13px;"><strong>Affiliated College:</strong> ${college || 'N/A'}</p>
              <p style="margin: 4px 0; font-size: 13px;"><strong>Internship Track:</strong> ${domain || 'Industry Program'}</p>
              <p style="margin: 4px 0; font-size: 13px;"><strong>Portal Login ID:</strong> ${email}</p>
            </div>
            <div style="text-align: center; margin: 28px 0 10px;">
              <a href="${appUrl}/login" style="background-color: #4f46e5; color: #ffffff; padding: 12px 28px; text-decoration: none; border-radius: 8px; font-weight: bold; font-size: 14px; display: inline-block;">
                Access Student Dashboard
              </a>
            </div>
          </div>
        </div>
      `,
    });

    return json(200, { success: true, messageId: info.messageId, companyName });
  } catch (err) {
    console.error('Error sending welcome email:', err);
    return json(500, { success: false, error: err?.message || 'Failed to dispatch email' });
  }
};
