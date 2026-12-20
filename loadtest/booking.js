// k6 run -e BASE_URL=https://your-app -e PATH_SUFFIX=book-naive|book -e RATE=50 loadtest/booking.js
// Each VU fires a booking as a different customer. Raise RATE (requests/sec) step by step to find the breaking point.
import http from 'k6/http';
import { check } from 'k6';
import { SharedArray } from 'k6/data';
import { Counter } from 'k6/metrics';

const data = new SharedArray('d', () => [JSON.parse(open('./tokens.json'))]);
const { eventId, tokens } = data[0];
const BASE = __ENV.BASE_URL || 'http://localhost:3000';
const SUFFIX = __ENV.PATH_SUFFIX || 'book';
const RATE = Number(__ENV.RATE) || 50;
const ok = new Counter('bookings_201'), soldOut = new Counter('sold_out_409');

export const options = {
  scenarios: { burst: { executor: 'constant-arrival-rate', rate: RATE, timeUnit: '1s', duration: __ENV.DURATION || '30s', preAllocatedVUs: RATE, maxVUs: RATE * 4 } },
  thresholds: { http_req_failed: ['rate<0.01'], http_req_duration: ['p(95)<1500'] },
};
export default function () {
  const t = tokens[(__VU * 7919 + __ITER) % tokens.length];
  const r = http.post(`${BASE}/events/${eventId}/${SUFFIX}`, JSON.stringify({ quantity: 1 }),
    { headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t}` }, timeout: '10s' });
  if (r.status === 201) ok.add(1); else if (r.status === 409) soldOut.add(1);
  check(r, { 'handled (201 or 409)': (x) => x.status === 201 || x.status === 409 });
}
