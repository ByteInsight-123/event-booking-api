const express = require('express');
const bcrypt = require('bcryptjs');
const { z, ZodError } = require('zod');
const { pool } = require('./db');
const { sign, authenticate, requireRole } = require('./auth');
const { enqueueBookingConfirmation, enqueueEventUpdated } = require('./queue');
const { sendEmail } = require('./email');

const app = express();
app.use(express.json({ limit: '100kb' }));

const asyncMw = (m) => (req, res, next) => m(req, res, next);
const organizer = [authenticate, requireRole('organizer')];
const customer = [authenticate, requireRole('customer')];
const uuid = z.string().uuid();

app.get('/', (_req, res) => res.json({ name: 'Event Booking API', health: '/health', docs: 'See README on GitHub' }));
// ---------- AUTH ----------
const registerSchema = z.object({
  name: z.string().min(1).max(100), email: z.string().email().toLowerCase(),
  password: z.string().min(8).max(100), role: z.enum(['organizer', 'customer']),
});
app.post('/auth/register', async (req, res) => {
  const d = registerSchema.parse(req.body);
  const hash = await bcrypt.hash(d.password, 10);
  try {
    const { rows } = await pool.query(
      'INSERT INTO users(name,email,password_hash,role) VALUES($1,$2,$3,$4) RETURNING id,name,email,role', [d.name, d.email, hash, d.role]);
    res.status(201).json({ user: rows[0], token: sign(rows[0]) });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Email already registered' });
    throw e;
  }
});
app.post('/auth/login', async (req, res) => {
  const d = z.object({ email: z.string().email().toLowerCase(), password: z.string() }).parse(req.body);
  const { rows } = await pool.query('SELECT * FROM users WHERE email=$1', [d.email]);
  if (!rows[0] || !(await bcrypt.compare(d.password, rows[0].password_hash))) return res.status(401).json({ error: 'Invalid credentials' });
  res.json({ user: { id: rows[0].id, name: rows[0].name, email: rows[0].email, role: rows[0].role }, token: sign(rows[0]) });
});

// ---------- EVENTS (public read) ----------
app.get('/events', async (req, res) => {
  const q = z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(20), q: z.string().optional() }).parse(req.query);
  const { rows } = await pool.query(
    `SELECT id,title,description,venue,starts_at,price_cents,total_tickets,available_tickets,status
       FROM events WHERE status='published' AND starts_at > now() AND ($3::text IS NULL OR title ILIKE '%'||$3||'%')
      ORDER BY starts_at LIMIT $1 OFFSET $2`, [q.limit, (q.page - 1) * q.limit, q.q ?? null]);
  res.json({ page: q.page, limit: q.limit, events: rows });
});
app.get('/events/:id', async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM events WHERE id=$1', [uuid.parse(req.params.id)]);
  rows[0] ? res.json(rows[0]) : res.status(404).json({ error: 'Event not found' });
});

// ---------- EVENTS (organizer) ----------
const eventSchema = z.object({
  title: z.string().min(1).max(200), description: z.string().max(5000).default(''), venue: z.string().min(1).max(300),
  starts_at: z.coerce.date(), price_cents: z.number().int().min(0).default(0), total_tickets: z.number().int().min(0).max(1_000_000),
});
app.post('/events', organizer, async (req, res) => {
  const d = eventSchema.parse(req.body);
  const { rows } = await pool.query(
    `INSERT INTO events(organizer_id,title,description,venue,starts_at,price_cents,total_tickets,available_tickets)
     VALUES($1,$2,$3,$4,$5,$6,$7,$7) RETURNING *`, [req.user.id, d.title, d.description, d.venue, d.starts_at, d.price_cents, d.total_tickets]);
  res.status(201).json(rows[0]);
});
app.get('/organizer/events', organizer, async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM events WHERE organizer_id=$1 ORDER BY starts_at', [req.user.id]);
  res.json(rows);
});

const WATCHED = ['title', 'description', 'venue', 'starts_at', 'status','price_cents']; // changes customers must hear about
app.put('/events/:id', organizer, async (req, res) => {
  const id = uuid.parse(req.params.id);
  const patch = eventSchema.extend({ status: z.enum(['published', 'cancelled']) }).partial().parse(req.body);
  const client = await pool.connect();
  let updated, changes = {};
  try {
    await client.query('BEGIN');
    const cur = (await client.query('SELECT * FROM events WHERE id=$1 AND organizer_id=$2 FOR UPDATE', [id, req.user.id])).rows[0];
    if (!cur) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Event not found (or not yours)' }); }
    const next = { ...cur, ...patch };
    const booked = cur.total_tickets - cur.available_tickets;
    if (patch.total_tickets !== undefined && patch.total_tickets < booked) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: `Cannot reduce capacity below already booked tickets (${booked})` });
    }
    next.available_tickets = next.total_tickets - booked;
    for (const k of WATCHED) {
      const a = cur[k] instanceof Date ? cur[k].toISOString() : cur[k];
      const b = next[k] instanceof Date ? next[k].toISOString() : next[k];
      if (a !== b) changes[k] = { from: a, to: b };
    }
    updated = (await client.query(
      `UPDATE events SET title=$2,description=$3,venue=$4,starts_at=$5,price_cents=$6,total_tickets=$7,available_tickets=$8,status=$9,updated_at=now()
        WHERE id=$1 RETURNING *`,
      [id, next.title, next.description, next.venue, next.starts_at, next.price_cents, next.total_tickets, next.available_tickets, next.status])).rows[0];
    await client.query('COMMIT');
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; } finally { client.release(); }
  if (Object.keys(changes).length) await enqueueEventUpdated(id, changes, updated.updated_at.getTime()); // after commit
  res.json({ event: updated, notified: Object.keys(changes).length > 0 });
});

app.delete('/events/:id', organizer, async (req, res) => { // soft-cancel, keeps booking history, notifies customers
  const id = uuid.parse(req.params.id);
  const { rows } = await pool.query(
    `UPDATE events SET status='cancelled', updated_at=now() WHERE id=$1 AND organizer_id=$2 AND status<>'cancelled' RETURNING updated_at`, [id, req.user.id]);
  if (!rows[0]) return res.status(404).json({ error: 'Event not found, not yours, or already cancelled' });
  await enqueueEventUpdated(id, { status: { from: 'published', to: 'cancelled' } }, rows[0].updated_at.getTime());
  res.json({ cancelled: true });
});

app.get('/events/:id/bookings', organizer, async (req, res) => {
  const id = uuid.parse(req.params.id);
  const own = await pool.query('SELECT 1 FROM events WHERE id=$1 AND organizer_id=$2', [id, req.user.id]);
  if (!own.rows[0]) return res.status(404).json({ error: 'Event not found (or not yours)' });
  const { rows } = await pool.query(
    `SELECT b.id,b.quantity,b.total_cents,b.status,b.created_at,u.name,u.email FROM bookings b JOIN users u ON u.id=b.user_id
      WHERE b.event_id=$1 ORDER BY b.created_at DESC LIMIT 500`, [id]);
  res.json(rows);
});

// Used by load tests to prove there is no overselling: booked_sum must equal total - available, and available >= 0
app.get('/events/:id/stats', organizer, async (req, res) => {
  const id = uuid.parse(req.params.id);
  const { rows } = await pool.query(
    `SELECT e.total_tickets,e.available_tickets,
            COALESCE((SELECT SUM(quantity) FROM bookings WHERE event_id=e.id AND status='confirmed'),0)::int AS booked_sum,
            (SELECT COUNT(*) FROM bookings WHERE event_id=e.id AND status='confirmed')::int AS booking_count
       FROM events e WHERE e.id=$1 AND e.organizer_id=$2`, [id, req.user.id]);
  rows[0] ? res.json({ ...rows[0], oversold: rows[0].booked_sum > rows[0].total_tickets }) : res.status(404).json({ error: 'Not found' });
});

// ---------- BOOKING (customer) : OPTIMIZED ----------
const bookSchema = z.object({ quantity: z.number().int().min(1).max(10) });
app.post('/events/:id/book', customer, async (req, res) => {
  const id = uuid.parse(req.params.id);
  const { quantity } = bookSchema.parse(req.body);
  const key = req.get('Idempotency-Key') || null;
  try {
    // ONE statement, ONE round trip, atomic: the guarded decrement + insert succeed or fail together.
    // The row lock taken by UPDATE serialises concurrent buyers of the same event; the WHERE clause makes oversell impossible.
    const { rows } = await pool.query(
      `WITH upd AS (
         UPDATE events SET available_tickets = available_tickets - $3
          WHERE id=$1 AND status='published' AND starts_at > now() AND available_tickets >= $3
          RETURNING id, price_cents)
       INSERT INTO bookings(event_id,user_id,quantity,total_cents,idempotency_key)
       SELECT id,$2,$3,price_cents*$3,$4 FROM upd RETURNING *`, [id, req.user.id, quantity, key]);
    if (!rows[0]) {
      const ev = (await pool.query('SELECT status,starts_at,available_tickets FROM events WHERE id=$1', [id])).rows[0];
      if (!ev) return res.status(404).json({ error: 'Event not found' });
      if (ev.status !== 'published' || ev.starts_at <= new Date()) return res.status(409).json({ error: 'Event is not open for booking' });
      return res.status(409).json({ error: 'Not enough tickets available', available: ev.available_tickets });
    }
    await enqueueBookingConfirmation(rows[0].id); // async: response does not wait for email
    res.status(201).json({ booking: rows[0], email: 'queued' });
  } catch (e) {
    if (e.code === '23505' && key) { // retry of an already-processed request -> return the original booking
      const { rows } = await pool.query('SELECT * FROM bookings WHERE user_id=$1 AND idempotency_key=$2', [req.user.id, key]);
      return res.status(200).json({ booking: rows[0], idempotent_replay: true });
    }
    throw e;
  }
});

// ---------- BOOKING : NAIVE BASELINE (first-draft implementation, kept ONLY to demo the breaking point) ----------
// Problems on purpose: read-then-write race (overselling), 3 round trips, email sent synchronously inside the request.
app.post('/events/:id/book-naive', customer, async (req, res) => {
  const id = uuid.parse(req.params.id);
  const { quantity } = bookSchema.parse(req.body);
  const ev = (await pool.query('SELECT * FROM events WHERE id=$1', [id])).rows[0];
  if (!ev) return res.status(404).json({ error: 'Event not found' });
  if (ev.available_tickets < quantity) return res.status(409).json({ error: 'Not enough tickets available' });
  await pool.query('UPDATE events SET available_tickets=$1 WHERE id=$2', [ev.available_tickets - quantity, id]); // lost-update race
  const b = (await pool.query(
    'INSERT INTO bookings(event_id,user_id,quantity,total_cents) VALUES($1,$2,$3,$4) RETURNING *', [id, req.user.id, quantity, ev.price_cents * quantity])).rows[0];
  const u = (await pool.query('SELECT email FROM users WHERE id=$1', [req.user.id])).rows[0];
  await sendEmail({ to: u.email, subject: `Booking confirmed: ${ev.title}`, html: `<p>Booking ${b.id} confirmed</p>` }); // blocks the request
  res.status(201).json({ booking: b });
});

app.get('/bookings/me', customer, async (req, res) => {
  const { rows } = await pool.query(
    `SELECT b.*,e.title,e.venue,e.starts_at FROM bookings b JOIN events e ON e.id=b.event_id WHERE b.user_id=$1 ORDER BY b.created_at DESC LIMIT 100`, [req.user.id]);
  res.json(rows);
});
app.delete('/bookings/:id', customer, async (req, res) => { // cancel -> seats go back
  const id = uuid.parse(req.params.id);
  const { rows } = await pool.query(
    `WITH c AS (UPDATE bookings SET status='cancelled' WHERE id=$1 AND user_id=$2 AND status='confirmed' RETURNING event_id, quantity)
     UPDATE events e SET available_tickets = available_tickets + c.quantity FROM c WHERE e.id=c.event_id RETURNING e.id`, [id, req.user.id]);
  rows[0] ? res.json({ cancelled: true }) : res.status(404).json({ error: 'Booking not found or already cancelled' });
});

// ---------- ERRORS ----------
app.use((err, _req, res, _next) => {
  if (err instanceof ZodError) return res.status(400).json({ error: 'Validation failed', details: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`) });
  if (err.code === '22P02') return res.status(400).json({ error: 'Malformed id' });
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

module.exports = app;
