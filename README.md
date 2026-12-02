# IRONWOOD &amp; ASH

**Live:** https://ironwood-ash.onrender.com · **Repo:** https://github.com/chukwualex/ironwood-ash

A real storefront, not a mockup. Express server, JSON-file database with atomic
writes, live review aggregates, integer-kobo money, Paystack-ready checkout.

- **Prices** — integer kobo end to end (`5000` = ₦50). Floats never touch money.
- **Ratings** — computed from the stored `reviews` array on every read. Nothing is
  hardcoded, nothing can drift from its own data.
- **Totals** — recomputed on the server from the database. The client's numbers
  are display only.
- **Stock** — decremented inside the write lock. Overselling returns `409`.
- **Cards** — Luhn-checked, expiry-checked, then discarded. Only the last four
  digits are ever written down.

## Run it

```bash
npm install
npm start                 # http://localhost:8080
npm run dev               # same, restarts on file change
```

`PORT` and `DATA_DIR` are read from the environment. First boot seeds
`data/db.json` from `seed.js`; after that the file is the truth.

## Deploy

```powershell
$env:GITHUB_TOKEN  = "ghp_..."      # repo scope
$env:RENDER_API_KEY = "rnd_..."     # optional, enables the Render step
node deploy.mjs
```

Creates the GitHub repo if it is not there, pushes `main`, then creates the
Render web service and prints its URL. Without a Render key it stops after the
push and prints the one-click Blueprint link.

`render.yaml` is a normal Render blueprint, so the dashboard route works too:
**New → Blueprint → pick the repo → Apply**.

Free plan note: the filesystem is ephemeral, so orders and new reviews reset on
redeploy. For persistence switch to `plan: starter` and uncomment the disk block
at the bottom of `render.yaml` (sets `DATA_DIR=/var/data`).

## API

| Method | Path | Does |
| --- | --- | --- |
| `GET` | `/api/health` | liveness, product/order counts, payment mode |
| `GET` | `/api/stats` | products, reviews, orders, mean rating, cheapest price |
| `GET` | `/api/products` | catalog with derived ratings + delivery rules |
| `GET` | `/api/products/:id` | one product with its reviews, newest first |
| `POST` | `/api/products/:id/reviews` | store a review, return the new aggregate |
| `POST` | `/api/orders` | validate, re-price, decrement stock, record the order |
| `GET` | `/api/orders/:id` | order lookup for the confirmation link |
| `POST` | `/api/auth/register` | create an account, issue a session cookie |
| `POST` | `/api/auth/login` | verify a password, issue a session cookie |
| `POST` | `/api/auth/logout` | revoke the presented session |
| `GET` | `/api/auth/me` | the signed-in account, or `null` |
| `GET` | `/api/account/orders` | the signed-in account's own orders |

### Accounts

An account is required to place an order. `POST /api/orders` answers `401` for
anyone without a session — an order with nobody attached is an order nobody can
look up, refund, or answer a question about later. Browsing, search, reviews
and the cart stay open to everyone; the gate is at the payment step.

- **Passwords** are hashed with `scrypt` (`N=16384, r=8, p=1`, 64-byte key,
  16-byte random salt). The parameters are stored with each hash so they can be
  raised later without invalidating existing accounts.
- **Sessions** are 32 random bytes in an `HttpOnly`, `SameSite=Lax` cookie,
  `Secure` when served over TLS. The database stores only the SHA-256 digest,
  so a leaked `db.json` cannot be replayed as a live login. 30-day expiry,
  revoked on logout, pruned on every write.
- **Login** runs the full scrypt derivation even for an unknown address, so the
  response time cannot be used to enumerate accounts. Wrong email and wrong
  password return the same 401.
- **Throttle**: 12 sign-in attempts per 15 minutes per IP.
- Orders and reviews carry `accountId`, which is what `GET /api/account/orders`
  filters on. Orders placed before the account layer existed have
  `accountId: null` and belong to nobody — they are still visible in the admin
  order book.

```bash
curl -c jar -X POST http://localhost:8080/api/auth/register \
  -H "Content-Type: application/json" \
  -d '{"name":"Ada Nwosu","email":"ada@example.com","password":"correct horse battery"}'

curl -b jar http://localhost:8080/api/account/orders
```

### Posting a review

```bash
curl -X POST http://localhost:8080/api/products/kn-11/reviews \
  -H "Content-Type: application/json" \
  -d '{"name":"Ada N.","rating":5,"body":"Held an edge through a whole weekend."}'
```

Returns the recomputed product, so the caller can patch the card without a
refetch:

```json
{ "product": { "id": "kn-11", "rating": { "avg": 4.75, "count": 4, "dist": [0,0,0,1,3] } } }
```

Throttled to 6 reviews per IP per 10 minutes.

### Placing an order

```bash
curl -X POST http://localhost:8080/api/orders \
  -H "Content-Type: application/json" \
  -d '{
    "items": [{ "id": "mt-01", "qty": 3 }],
    "customer": { "name":"Ada Nwosu", "email":"ada@example.com", "phone":"08012345678",
                  "address":"14 Adeola Odeku Street", "city":"Lagos", "state":"Lagos" },
    "card": { "number":"4084084084084081", "exp":"12/29", "cvc":"123" }
  }'
```

Test card: `4084 0840 8408 4081`, any future expiry, any 3–4 digit CVC.

Delivery is ₦300 flat, free over ₦5,000. Every line is re-priced from the
database — a tampered cart cannot change what is charged.

## Payment

Without `PAYSTACK_SECRET_KEY` the store runs in **simulated** mode: orders are
recorded, stock moves, nothing is charged, and the receipt says so plainly.

With the key set, the checkout is real:

1. `POST /api/orders` prices the cart, creates the order as `pending`, and
   **holds** the stock inside the same write lock that checked it. Two
   checkouts for the last unit cannot both pass that gate, so nobody is
   charged for something already gone. The hold lasts 30 minutes.
2. Paystack `transaction/initialize` is called for the server-computed total.
   The buyer gets `authorizationUrl` and enters their card on Paystack — the
   card never touches this server.
3. Three independent paths can settle the order:
   - `POST /api/paystack/webhook` — HMAC-SHA512 over the raw body against
     `x-paystack-signature`, `timingSafeEqual`, `charge.success` only.
   - `GET /api/orders/:id/verify` — the browser's return trip asks Paystack
     directly. Never trusts the amount the browser reports.
   - the reconciliation sweep — every pending order older than 45s is checked
     on boot and every five minutes, so a lost webhook or a closed tab still
     settles.
4. An unpaid hold is released when it expires: Paystack is asked one last time
   (a slow success settles instead of being discarded), and only then does the
   stock go back on the shelf. The order becomes `expired`. If the money lands
   after the hold lapsed and the stock is gone, the order is flagged
   `refund_due` rather than left paid and unfulfillable.

Settlement is idempotent: the paid-check lives inside the write lock, so a
replayed webhook cannot decrement stock twice.

**Amount rules.** Paystack can be configured to pass its fee to the buyer, so
the charge may exceed the order total. The rules are: no amount → refuse;
`requested_amount` differs from the order total → refuse (the reference was
reused); charged less than the total → refuse, never settle short; charged more
→ accept, record `chargedKobo` and `feesKobo`.

Webhook URL to paste into the Paystack dashboard:

```
https://ironwood-ash.onrender.com/api/paystack/webhook
```

Set the key in the Render dashboard (Environment) or with one call:

```
PUT https://api.render.com/v1/services/<serviceId>/env-vars
[{"key":"PAYSTACK_SECRET_KEY","value":"sk_test_..."}]
```

Test mode: card `4084 0840 8408 4081`, any future expiry, any CVC, PIN `0000`,
OTP `123456`.

### Reading the order book

Set `ADMIN_TOKEN` to enable a read-only listing. Unset, the endpoint 404s.

```bash
curl -H "x-admin-token: $ADMIN_TOKEN" \
  https://ironwood-ash.onrender.com/api/admin/orders
```

Returns `totals` (orders, paid, pending, unpaid, `collectedKobo`, payment mode)
and the newest orders with `status`, `totalKobo`, `chargedKobo`, `feesKobo` and
`settledBy` (`webhook` | `verify` | `reconcile` | `simulated`).

## Catalog

16 items across 8 categories, from ₦50 (a ten-box pack of matches) to ₦5,500
(a hand grinder). To change a price, edit `priceKobo` in `data/db.json` — or
`seed.js` if you want it in the seed. Restart picks it up; no build step.

Images live in `public/img/`, 800×800 JPEG. `fetch-images.ps1` and
`fetch-staples.ps1` pull from Wikimedia Commons; `normalise-images.ps1`
centre-crops, resizes and re-encodes everything in that folder. Credits for all
photography are in the footer.

## Layout

```
server.js              API + static host, all money and validation
store.js               JSON persistence, atomic writes, serialised mutations
seed.js                initial catalog and reviews
public/index.html      storefront (single file, no build)
public/404.html        not-found page
public/img/            product photography
deploy.mjs             GitHub + Render, one command
render.yaml            Render blueprint
```

## Motion

Scroll progress bar, staggered hero rise, ken-burns and parallax hero, rotating
seal, marquee ticker, `IntersectionObserver` card reveal, image shimmer → fade,
hover zoom, fly-to-cart clone, badge spring pop, cart line slide-in, modal
scale-rise, error shake, order tick pop, toast spring.

All of it is inside `@media (prefers-reduced-motion: no-preference)` or gated on
the media query in JS — nothing animates for a user who asked it not to.
