const nodemailer = require('nodemailer');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../../.env') });
require('dotenv').config();

const mailPort = parseInt(process.env.MAIL_PORT || '587', 10);
const isSecure = mailPort === 465;
const mailHost = process.env.MAIL_HOST || 'smtp.gmail.com';
const smtpUser = process.env.MAIL_USERNAME || process.env.SMTP_USER;
const smtpPass = process.env.MAIL_PASSWORD || process.env.SMTP_PASS;

const transporter = nodemailer.createTransport({
  host: mailHost,
  port: mailPort,
  secure: isSecure,
  auth: {
    user: smtpUser,
    pass: smtpPass,
  },
  tls: {
    rejectUnauthorized: false
  }
});

/**
 * Send OTP email to the user
 * @param {string} to - recipient email
 * @param {string} otp - 6-digit OTP
 */
const sendOtpEmail = async (to, otp) => {
  const fromName = process.env.MAIL_FROM_NAME || 'Split Expense';
  const fromAddress = process.env.MAIL_FROM_ADDRESS || smtpUser;

  const mailOptions = {
    from: `"${fromName}" <${fromAddress}>`,
    to,
    subject: 'Your OTP for Split Expense',
    html: `
      <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 480px; margin: 0 auto; background: #ffffff; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 24px rgba(0,0,0,0.08);">
        <div style="background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); padding: 32px 24px; text-align: center;">
          <h1 style="color: #ffffff; margin: 0; font-size: 24px; font-weight: 600;">Split Expense</h1>
          <p style="color: rgba(255,255,255,0.85); margin: 8px 0 0; font-size: 14px;">Email Verification</p>
        </div>
        <div style="padding: 32px 24px; text-align: center;">
          <p style="color: #374151; font-size: 16px; margin: 0 0 24px;">Use the following OTP to verify your email address:</p>
          <div style="background: #f3f4f6; border-radius: 8px; padding: 16px 24px; display: inline-block; margin: 0 0 24px;">
            <span style="font-size: 32px; font-weight: 700; letter-spacing: 8px; color: #1f2937;">${otp}</span>
          </div>
          <p style="color: #6b7280; font-size: 13px; margin: 0;">This OTP is valid for <strong>5 minutes</strong>. Do not share it with anyone.</p>
        </div>
        <div style="background: #f9fafb; padding: 16px 24px; text-align: center; border-top: 1px solid #e5e7eb;">
          <p style="color: #9ca3af; font-size: 12px; margin: 0;">© ${new Date().getFullYear()} Split Expense App</p>
        </div>
      </div>
    `,
  };

  return await transporter.sendMail(mailOptions);
};

/**
 * Escape HTML special characters for safe plain-text-to-HTML rendering.
 * @param {string} str
 */
const escapeHtml = (str) =>
  String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/**
 * Send a custom email (used by outreach/batch email API)
 * @param {object} options
 * @param {string} options.to - recipient email
 * @param {string} options.subject - email subject
 * @param {string} options.message - plain text body
 * @param {string} [options.html] - optional HTML body override
 * @param {string} [options.fromName] - optional sender display name
 * @param {string} [options.replyTo] - optional reply-to address
 */
const sendCustomEmail = async ({ to, subject, message, html, fromName, replyTo }) => {
  const senderName = fromName || process.env.OUTREACH_FROM_NAME || process.env.MAIL_FROM_NAME || 'Taksh Asalaliya';
  const fromAddress = process.env.MAIL_FROM_ADDRESS || smtpUser;
  const textBody = String(message || '');
  const htmlBody = html || `<div style="font-family: Arial, sans-serif; font-size: 14px; line-height: 1.6; color: #111827; white-space: pre-wrap;">${escapeHtml(textBody)}</div>`;

  const mailOptions = {
    from: `"${senderName}" <${fromAddress}>`,
    to,
    subject,
    text: textBody,
    html: htmlBody,
  };

  if (replyTo) {
    mailOptions.replyTo = replyTo;
  }

  return await transporter.sendMail(mailOptions);
};

module.exports = { sendOtpEmail, sendCustomEmail, transporter };
