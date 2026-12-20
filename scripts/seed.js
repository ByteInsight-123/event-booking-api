// Usage: BASE_URL=https://... TICKETS=500 USERS=300 node scripts/seed.js   -> writes loadtest/tokens.json
const fs = require('fs');
const BASE = process.env.BASE_URL || 'http://localhost:3000';
const USERS = Number(process.env.USERS) || 300, TICKETS = Number(process.env.TICKETS) || 500;
const run = Date.now();
const post = async (path, body, token) => {
  const r = await fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path} ${r.status} ${await r.text()}`);
  return r.json();
};
(async () => {
  const org = await post('/auth/register', { name: 'Load Org', email: `org-${run}@loadtest.dev`, password: 'password123', role: 'organizer' });
  const ev = await post('/events', { title: `Load test ${run}`, venue: 'Arena', starts_at: new Date(Date.now() + 7 * 864e5), total_tickets: TICKETS, price_cents: 1000 }, org.token);
  const tokens = [];
  for (let i = 0; i < USERS; i += 20) { // 20 at a time (bcrypt is CPU heavy)
    const batch = await Promise.all(Array.from({ length: Math.min(20, USERS - i) }, (_, j) =>
      post('/auth/register', { name: `U${i + j}`, email: `u${i + j}-${run}@loadtest.dev`, password: 'password123', role: 'customer' })));
    tokens.push(...batch.map((b) => b.token));
  }
  fs.writeFileSync('loadtest/tokens.json', JSON.stringify({ eventId: ev.id, orgToken: org.token, tokens }));
  console.log(`event ${ev.id}: ${TICKETS} tickets, ${tokens.length} customers -> loadtest/tokens.json`);
})();
