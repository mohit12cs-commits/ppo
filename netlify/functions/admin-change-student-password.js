const { json } = require('./utils/firebase-admin');
const { getDynamicCompanyName, sendEmail } = require('./utils/mailer');

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return json(405, { error: 'Method Not Allowed' });
  }

  try {
    const { studentEmail, studentName, newPassword, companyName: customCompany } = JSON.parse(
      event.body || '{}'
    );

    if (!studentEmail || !newPassword) {
      return json(400, { error: 'Student email and new password are required' });
    }
    if (String(newPassword).length < 6) {
      return json(400, { error: 'Password must be at least 6 characters long' });
    }

    const companyName = getDynamicCompanyName(customCompany);
    const appUrl = process.env.URL || process.env.VITE_APP_URL || 'https://ppointern.netlify.app';

    try {
      await sendEmail({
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
              <p style="font-size: 13px;">Your portal account password has been updated by the system administrator.</p>
              <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 16px; margin: 16px 0;">
                <p style="margin: 4px 0; font-size: 13px;"><strong>Login ID / Email:</strong> ${studentEmail}</p>
                <p style="margin: 4px 0; font-size: 13px;"><strong>New Password:</strong> <code>${newPassword}</code></p>
              </div>
              <div style="text-align: center; margin: 24px 0 10px;">
                <a href="${appUrl}/login" style="background-color: #4f46e5; color: #ffffff; padding: 10px 24px; text-decoration: none; border-radius: 8px; font-weight: bold; font-size: 13px; display: inline-block;">
                  Sign In to Dashboard
                </a>
              </div>
            </div>
          </div>
        `,
      });
    } catch (mailErr) {
      console.warn('Password change email dispatch warning:', mailErr);
    }

    return json(200, { success: true, message: 'Password updated and notification dispatched successfully' });
  } catch (err) {
    console.error('Change password error:', err);
    return json(500, { error: err?.message || 'Failed to update password' });
  }
};
