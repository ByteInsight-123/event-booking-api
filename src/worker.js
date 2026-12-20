const { Worker } = require('bullmq');
const { pool } = require('./db');
const { sendEmail } = require('./email');
const { emailQueue, mkConn } = require('./queue');

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = (d) => new Date(d).toUTCString();

async function bookingConfirmation({ bookingId }) {
  const { rows } = await pool.query(
    `SELECT b.id, b.quantity, b.total_cents, u.email, u.name, e.title, e.venue, e.starts_at
       FROM bookings b JOIN users u ON u.id=b.user_id JOIN events e ON e.id=b.event_id WHERE b.id=$1`, [bookingId]);
  if (!rows[0]) return; // booking gone, nothing to do
  const b = rows[0];
  await sendEmail({
    to: b.email,
    subject: `Booking confirmed: ${b.title}`,
    html: `<h2>You're in, ${esc(b.name)}!</h2>
      <p>${b.quantity} ticket(s) for <b>${esc(b.title)}</b></p>
      <p>When: ${fmt(b.starts_at)}<br>Where: ${esc(b.venue)}<br>Total: ${(b.total_cents / 100).toFixed(2)}<br>Booking ID: ${b.id}</p>`,
  });
}

// Fan-out: one job per customer so a single bad address doesn't block/retry the whole batch
async function eventUpdated({ eventId, changes }) {
  const { rows: ev } = await pool.query('SELECT title FROM events WHERE id=$1', [eventId]);
  if (!ev[0]) return;
  const { rows: users } = await pool.query(
    `SELECT DISTINCT u.id, u.email, u.name FROM bookings b JOIN users u ON u.id=b.user_id
      WHERE b.event_id=$1 AND b.status='confirmed'`, [eventId]);
  if (!users.length) return;
  const tag = Date.now();
  await emailQueue.addBulk(users.map((u) => ({
    name: 'event-update-email',
    data: { eventId, title: ev[0].title, changes, to: u.email, userName: u.name },
    opts: { jobId: `event-update-email-${eventId}-${u.id}-${tag}` },
  })));
}

async function eventUpdateEmail({ title, changes, to, userName }) {
  const rows = Object.entries(changes)
    .map(([k, v]) => `<li><b>${esc(k)}</b>: ${esc(v.from)} → ${esc(v.to)}</li>`).join('');
  await sendEmail({
    to,
    subject: `Update to your event: ${title}`,
    html: `<p>Hi ${esc(userName)}, the event <b>${esc(title)}</b> you booked has changed:</p><ul>${rows}</ul>`,
  });
}

const handlers = { 'booking-confirmation': bookingConfirmation, 'event-updated': eventUpdated, 'event-update-email': eventUpdateEmail };

function startWorker() {
  const w = new Worker('email', (job) => handlers[job.name](job.data), {
    connection: mkConn(),
    concurrency: Number(process.env.WORKER_CONCURRENCY) || 5,
  });
  w.on('failed', (job, err) => console.error(`[job ${job?.name} ${job?.id}] attempt ${job?.attemptsMade} failed:`, err.message));
  w.on('completed', (job) => console.log(`[job ${job.name} ${job.id}] done`));
  return w;
}
module.exports = { startWorker };
if (require.main === module) startWorker();
