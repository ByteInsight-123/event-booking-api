const B = process.env.BASE_URL || 'http://localhost:3000';
const call = async (m, p, body, t) => {
  const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json', ...(t && { Authorization: 'Bearer ' + t }) }, body: body && JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  console.log(m, p, '->', r.status, JSON.stringify(j).slice(0, 150));
  return j;
};
(async () => {
  const id = Date.now();
  const org = await call('POST', '/auth/register', { name: 'Org', email: `org${id}@t.com`, password: 'password123', role: 'organizer' });
  const cust = await call('POST', '/auth/register', { name: 'Cust', email: process.env.CUST_EMAIL || `c${id}@t.com`, password: 'password123', role: 'customer' });
  const ev = await call('POST', '/events', { title: 'Concert', venue: 'Arena', starts_at: '2027-02-01T18:00:00Z', total_tickets: 10, price_cents: 500 }, org.token);
  console.log('--- should be 403:');
  await call('POST', '/events', { title: 'x', venue: 'y', starts_at: '2027-02-01T18:00:00Z', total_tickets: 1 }, cust.token);
  await call('POST', `/events/${ev.id}/book`, { quantity: 1 }, org.token);
  console.log('--- booking (201), too many (409):');
  await call('POST', `/events/${ev.id}/book`, { quantity: 2 }, cust.token);
  await call('POST', `/events/${ev.id}/book`, { quantity: 9 }, cust.token);
  console.log('--- update event (triggers notification job):');
  await call('PUT', `/events/${ev.id}`, { venue: 'New Venue' }, org.token);
  await call('GET', `/events/${ev.id}/stats`, null, org.token);
})();