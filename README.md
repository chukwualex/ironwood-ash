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
recorded, stock moves, nothing is charged.

With the key set, `/api/orders` also calls Paystack's
`transaction/initialize` for the server-computed total and returns an
`authorizationUrl` for the buyer to complete payment. If Paystack is unreachable
the order still stands and the response says `mode: "simulated"` — the failure
never costs the customer their cart.

```powershell
$env:PAYSTACK_SECRET_KEY = "sk_test_..."
npm start
```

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
