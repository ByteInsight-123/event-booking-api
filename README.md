# Event Booking System – Backend API

Node.js (Express 5) · PostgreSQL · Redis + BullMQ · Brevo/Resend (real emails) · k6 (load tests)

**Live URL:** `<paste Render URL>`  **Demo video:** `<paste Loom link>`

## 1. Roles & access control
| Role | Can do |
|---|---|
| Public | `GET /events`, `GET /events/:id`, register/login |
| Customer | book tickets, list/cancel own bookings |
| Organizer | create/update/cancel **own** events, view bookings + stats of **own** events |

JWT (7d) carries `sub`, `role`. `authenticate` + `requireRole()` middleware = RBAC. Ownership is enforced in SQL (`WHERE organizer_id = $user`), so organizer A can't touch organizer B's event (returns 404, doesn't leak existence).

## 2. API
```
POST /auth/register {name,email,password,role}   POST /auth/login
GET  /events?page&limit&q        GET /events/:id
POST /events                     (organizer)
PUT  /events/:id                 (organizer, owner) -> triggers Background Task 2
DELETE /events/:id               (organizer, owner) soft-cancel -> triggers Background Task 2
GET  /organizer/events           GET /events/:id/bookings    GET /events/:id/stats
POST /events/:id/book  {quantity}  header Idempotency-Key (optional)   (customer) -> triggers Background Task 1
GET  /bookings/me                DELETE /bookings/:id  (cancel, seats returned)
POST /events/:id/book-naive      FIRST-DRAFT version, kept only for the load-test comparison
```

## 3. Design decisions
1. **Overselling prevention in the database, not the app.** `CHECK (available_tickets >= 0)` plus a guarded atomic decrement (`UPDATE ... WHERE available_tickets >= qty`). Correct under any concurrency and any number of app instances (no in-memory locks).
2. **Booking = one SQL statement** (CTE: guarded UPDATE + INSERT). One round trip, atomic, short row lock. Compared to read → check → write → insert (4+ round trips, race condition).
3. **Idempotency-Key** (unique index per user): client retries/double clicks never double-book; the replay returns the original booking.
4. **Emails are never sent in the request path.** The API enqueues a BullMQ job (Redis) and returns `201` immediately. Worker: 5 retries with exponential backoff; `jobId` dedupes (one confirmation per booking).
5. **Event update notification = fan-out.** `event-updated` job → finds distinct customers with confirmed bookings → one `event-update-email` job per customer (a failing address retries alone; nobody gets duplicates). Only customer-relevant fields (title, description, venue, starts_at, status) trigger notifications, not price/capacity tweaks.
6. **Capacity edits are safe:** `PUT` locks the event row (`FOR UPDATE`), recalculates `available = new_total - already_booked`, and rejects reducing below booked tickets.
7. **Email over HTTPS API (Brevo)**, not SMTP – many free hosts block SMTP ports.
8. **Worker embedded in the web process** (`EMBED_WORKER=true`) to stay on free tier; set `EMBED_WORKER=false` and run `node src/worker.js` as a separate service to scale independently. Same code.
9. **Stateless JWT auth** → no DB/Redis lookup per request. bcrypt only on register/login.
10. **Known trade-off:** enqueue happens after the DB commit. If the process dies between the two, a booking could exist without an email. Production fix: transactional outbox table polled by the worker (not built, time-boxed).
11. **Soft cancel for events** keeps booking history and still notifies customers.

## 4. Performance work
### Setup
```
npm run seed        # BASE_URL, USERS=300, TICKETS=500 -> loadtest/tokens.json
k6 run -e BASE_URL=<url> -e PATH_SUFFIX=book-naive -e RATE=50 loadtest/booking.js
```
Load test uses `EMAIL_PROVIDER=simulated` (300 ms fake latency) so we don't spam real inboxes. After each run call `GET /events/:id/stats`: `oversold` must be `false`.
Re-seed (fresh event) between runs.

### Phase 1 – Naive baseline (`/book-naive`, `PG_POOL_MAX=10`)
Problems: lost-update race (overselling), 4 sequential queries, email awaited inside request (holds a DB-pool slot + connection ≈ 300 ms+).
| RATE (req/s) | p95 | errors/timeouts | oversold? |
|---|---|---|---|
| 10 | | | |
| 25 | | | |
| 50 | | | |
| 100 | | | |
**Breaking point:** `<fill in>`

### Phase 2 – Optimized (`/book`)
Changes: atomic single-statement booking, email moved to queue, pool tuned, keep-alive, indexes.
| RATE | p95 | errors | oversold? |
|---|---|---|---|
| 50 | | | |
| 100 | | | |
| 250 | | | |
| 500 | | | |
**Final limit:** `<fill in>`

### Further optimizations (explored / next)
- Redis `DECRBY` / Lua stock gate to reject sold-out requests before touching Postgres (hot-row contention is the ceiling for one very popular event).
- Multiple instances / Node `cluster` (safe, since correctness lives in the DB); PgBouncer for connection pooling.
- Bulk fan-out already via `addBulk`; throttle worker concurrency to the email provider's rate limit.
- Free-tier hosting (0.1–0.5 CPU, small Postgres) is the real bottleneck; numbers above are for that environment.

## 5. Run locally
```
cp .env.example .env   # fill values
docker run -d -p 5432:5432 -e POSTGRES_PASSWORD=pass -e POSTGRES_DB=events postgres:16
docker run -d -p 6379:6379 redis:7
npm i && npm start     # migrates automatically
```
## 6. Deploy (Render)
1. Push repo to GitHub. 2. Render → New → Blueprint → select repo (uses `render.yaml`: web service + Postgres + Key Value). 3. Set `BREVO_API_KEY`, `EMAIL_FROM_EMAIL` (a sender verified in Brevo). 4. Hit `/health`.
