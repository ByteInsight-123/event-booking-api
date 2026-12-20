// Pluggable email provider. All providers use HTTPS APIs (many PaaS hosts block SMTP ports).
async function sendEmail({ to, subject, html }) {
  const provider = process.env.EMAIL_PROVIDER || 'brevo';
  const fromEmail = process.env.EMAIL_FROM_EMAIL;
  const fromName = process.env.EMAIL_FROM_NAME || 'Event Booking';

  if (provider === 'simulated') { // load-test only: fake network latency
    await new Promise((r) => setTimeout(r, Number(process.env.SIM_EMAIL_MS) || 300));
    return;
  }
  let res;
  if (provider === 'resend') {
    res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: `${fromName} <${fromEmail}>`, to: [to], subject, html }),
    });
  } else {
    res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': process.env.BREVO_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sender: { name: fromName, email: fromEmail }, to: [{ email: to }], subject, htmlContent: html }),
    });
  }
  if (!res.ok) throw new Error(`Email provider ${provider} failed: ${res.status} ${await res.text()}`); // throw => BullMQ retries
}
module.exports = { sendEmail };
