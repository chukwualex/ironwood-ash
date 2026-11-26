/**
 * IRONWOOD & ASH — API + storefront host.
 *
 * Money is integer kobo end to end. Every total is recomputed here from the
 * database, never trusted from the client. Ratings are derived from stored
 * reviews on each read. Card numbers are validated, then discarded — only the
 * last four digits are ever written down.
 */

import express from "express";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import * as store from "./store.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 8080;
const DELIVERY_KOBO = 30000;          // ₦300 flat
const FREE_DELIVERY_FROM = 500000;    // free over ₦5,000
const PAYSTACK_KEY = process.env.PAYSTACK_SECRET_KEY || "";

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(express.json({ limit: "64kb" }));

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  next();
});

/* ------------------------------------------------------------------ *
 *  helpers
 * ------------------------------------------------------------------ */

const isStr = (v) => typeof v === "string" && v.trim().length > 0;
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

function ratingOf(reviews) {
  if (!reviews || reviews.length === 0) return { avg: 0, count: 0, dist: [0, 0, 0, 0, 0] };
  const dist = [0, 0, 0, 0, 0];              // index 0 = 1 star … 4 = 5 stars
  let sum = 0;
  for (const r of reviews) {
    sum += r.rating;
    dist[clamp(r.rating, 1, 5) - 1] += 1;
  }
  return {
    avg: Math.round((sum / reviews.length) * 100) / 100,
    count: reviews.length,
    dist
  };
}

function publicProduct(p) {
  const rating = ratingOf(p.reviews);
  return {
    id: p.id,
    name: p.name,
    cat: p.cat,
    priceKobo: p.priceKobo,
    wasKobo: p.wasKobo,
    stock: p.stock,
    badge: p.badge || "",
    img: p.img,
    desc: p.desc,
    rating
  };
}

function luhn(number) {
  const d = String(number).replace(/\D/g, "");
  if (d.length < 13 || d.length > 19) return false;
  let sum = 0;
  let alt = false;
  for (let i = d.length - 1; i >= 0; i--) {
    let n = Number(d[i]);
    if (alt) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

function expiryValid(value) {
  const m = /^(\d{2})\s*\/\s*(\d{2})$/.exec(String(value).trim());
  if (!m) return false;
  const mm = Number(m[1]);
  const yy = 2000 + Number(m[2]);
  if (mm < 1 || mm > 12) return false;
  return new Date(yy, mm, 1) > new Date();
}

const orderId = () =>
  "IA-" +
  Date.now().toString(36).toUpperCase().slice(-5) +
  crypto.randomBytes(2).toString("hex").toUpperCase();

/* naive in-memory throttle: 6 reviews / 10 min / ip */
const reviewHits = new Map();
function reviewAllowed(ip) {
  const now = Date.now();
  const win = 10 * 60 * 1000;
  const arr = (reviewHits.get(ip) || []).filter((t) => now - t < win);
  if (arr.length >= 6) { reviewHits.set(ip, arr); return false; }
  arr.push(now);
  reviewHits.set(ip, arr);
  if (reviewHits.size > 5000) reviewHits.clear();
  return true;
}

/* ------------------------------------------------------------------ *
 *  health + meta
 * ------------------------------------------------------------------ */

app.get("/api/health", (req, res) => {
  const db = store.data();
  res.json({
    ok: true,
    service: "ironwood-ash",
    products: db.products.length,
    orders: db.orders.length,
    payment: PAYSTACK_KEY ? "paystack" : "simulated",
    dataDir: store.paths.DATA_DIR,
    uptimeSeconds: Math.round(process.uptime())
  });
});

app.get("/api/stats", (req, res) => {
  const db = store.data();
  const reviews = db.products.flatMap((p) => p.reviews);
  const avg = reviews.length
    ? Math.round((reviews.reduce((s, r) => s + r.rating, 0) / reviews.length) * 100) / 100
    : 0;
  const cheapest = Math.min(...db.products.map((p) => p.priceKobo));
  res.json({
    products: db.products.length,
    reviews: reviews.length,
    orders: db.orders.length,
    avgRating: avg,
    cheapestKobo: cheapest
  });
});

/* ------------------------------------------------------------------ *
 *  products
 * ------------------------------------------------------------------ */

app.get("/api/products", (req, res) => {
  const db = store.data();
  const list = db.products.map(publicProduct);
  res.json({
    products: list,
    cheapestKobo: Math.min(...list.map((p) => p.priceKobo)),
    deliveryKobo: DELIVERY_KOBO,
    freeDeliveryFromKobo: FREE_DELIVERY_FROM
  });
});

app.get("/api/products/:id", (req, res) => {
  const db = store.data();
  const p = db.products.find((x) => x.id === req.params.id);
  if (!p) return res.status(404).json({ error: "No such product." });

  res.json({
    ...publicProduct(p),
    reviews: [...p.reviews]
      .sort((a, b) => new Date(b.at) - new Date(a.at))
      .map((r) => ({ id: r.id, name: r.name, rating: r.rating, body: r.body, at: r.at }))
  });
});

app.post("/api/products/:id/reviews", async (req, res) => {
  const db = store.data();
  const p = db.products.find((x) => x.id === req.params.id);
  if (!p) return res.status(404).json({ error: "No such product." });

  if (!reviewAllowed(req.ip)) {
    return res.status(429).json({ error: "Too many reviews from this address. Try again later." });
  }

  const { name, rating, body } = req.body || {};
  if (!isStr(name) || name.trim().length < 2 || name.trim().length > 40) {
    return res.status(400).json({ error: "Name must be 2–40 characters." });
  }
  const stars = Number(rating);
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) {
    return res.status(400).json({ error: "Rating must be a whole number from 1 to 5." });
  }
  if (!isStr(body) || body.trim().length < 3 || body.trim().length > 600) {
    return res.status(400).json({ error: "Review must be 3–600 characters." });
  }

  const entry = {
    id: "rv_" + crypto.randomBytes(4).toString("hex"),
    name: name.trim().slice(0, 40),
    rating: stars,
    body: body.trim().slice(0, 600),
    at: new Date().toISOString(),
    ip: crypto.createHash("sha256").update(String(req.ip)).digest("hex").slice(0, 12)
  };

  const result = await store.mutate((db) => {
    const prod = db.products.find((x) => x.id === p.id);
    prod.reviews.push(entry);
    return publicProduct(prod);
  });

  res.status(201).json({
    product: result,
    review: { id: entry.id, name: entry.name, rating: entry.rating, body: entry.body, at: entry.at }
  });
});

/* ------------------------------------------------------------------ *
 *  orders
 * ------------------------------------------------------------------ */

app.post("/api/orders", async (req, res) => {
  const db = store.data();
  const { items, customer, card } = req.body || {};

  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: "Cart is empty." });
  }
  if (items.length > 40) {
    return res.status(400).json({ error: "Too many distinct items in one order." });
  }

  /* --- customer --- */
  const c = customer || {};
  const name = isStr(c.name) ? c.name.trim() : "";
  const email = isStr(c.email) ? c.email.trim() : "";
  const phone = isStr(c.phone) ? c.phone.replace(/\s+/g, "") : "";
  const address = isStr(c.address) ? c.address.trim() : "";
  const city = isStr(c.city) ? c.city.trim() : "";
  const region = isStr(c.state) ? c.state.trim() : "";

  if (name.length < 2) return res.status(400).json({ error: "Enter a full name." });
  if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(email)) return res.status(400).json({ error: "Email looks off." });
  if (!/^(\+?234|0)[789]\d{9}$/.test(phone)) return res.status(400).json({ error: "Enter a Nigerian phone number, e.g. 08012345678." });
  if (address.length < 4) return res.status(400).json({ error: "Enter a delivery address." });
  if (city.length < 2) return res.status(400).json({ error: "Enter a city." });
  if (region.length < 2) return res.status(400).json({ error: "Enter a state." });

  /* --- card --- */
  const k = card || {};
  const number = String(k.number || "").replace(/\D/g, "");
  const exp = String(k.exp || "");
  const cvc = String(k.cvc || "").replace(/\D/g, "");
  if (!luhn(number)) return res.status(400).json({ error: "Card number fails the check digit." });
  if (!expiryValid(exp)) return res.status(400).json({ error: "Card is expired or malformed." });
  if (!/^\d{3,4}$/.test(cvc)) return res.status(400).json({ error: "CVC must be 3 or 4 digits." });

  /* --- line items, priced from the database --- */
  const wanted = new Map();
  for (const raw of items) {
    const id = raw && raw.id;
    const qty = Math.floor(Number(raw && raw.qty));
    if (!isStr(id) || !Number.isFinite(qty) || qty < 1) {
      return res.status(400).json({ error: "Malformed cart line." });
    }
    wanted.set(id, (wanted.get(id) || 0) + qty);
  }

  const lines = [];
  let subtotal = 0;
  for (const [id, qty] of wanted) {
    const p = db.products.find((x) => x.id === id);
    if (!p) return res.status(400).json({ error: `Item ${id} is not on the shelf.` });
    if (qty > 99) return res.status(400).json({ error: `Too many of ${p.name}.` });
    if (p.stock < qty) {
      return res.status(409).json({
        error: p.stock === 0
          ? `${p.name} is sold out.`
          : `Only ${p.stock} of ${p.name} left.`
      });
    }
    const lineTotal = p.priceKobo * qty;
    subtotal += lineTotal;
    lines.push({ id: p.id, name: p.name, qty, unitKobo: p.priceKobo, lineKobo: lineTotal });
  }

  const delivery = subtotal >= FREE_DELIVERY_FROM ? 0 : DELIVERY_KOBO;
  const total = subtotal + delivery;

  /* --- commit: re-check stock inside the write lock, then decrement --- */
  let committed;
  try {
    committed = await store.mutate((db) => {
      for (const line of lines) {
        const p = db.products.find((x) => x.id === line.id);
        if (!p || p.stock < line.qty) {
          throw Object.assign(new Error("stock changed"), { status: 409, line });
        }
      }
      for (const line of lines) {
        const p = db.products.find((x) => x.id === line.id);
        p.stock -= line.qty;
      }
      const order = {
        id: orderId(),
        status: "paid",
        at: new Date().toISOString(),
        items: lines,
        subtotalKobo: subtotal,
        deliveryKobo: delivery,
        totalKobo: total,
        customer: { name, email, phone, address, city, state: region },
        cardLast4: number.slice(-4),
        cardBrand: number.startsWith("4") ? "visa" : number.startsWith("5") ? "mastercard" : "card",
        paymentMode: PAYSTACK_KEY ? "paystack" : "simulated"
      };
      db.orders.push(order);
      return order;
    });
  } catch (err) {
    if (err.status === 409) {
      return res.status(409).json({ error: `Not enough stock for ${err.line.name}.` });
    }
    throw err;
  }

  /* --- optional real gateway --- */
  let payment = { mode: "simulated", reference: committed.id };
  if (PAYSTACK_KEY) {
    try {
      const r = await fetch("https://api.paystack.co/transaction/initialize", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${PAYSTACK_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          email,
          amount: total,
          currency: "NGN",
          reference: committed.id,
          callback_url: `${req.protocol}://${req.get("host")}/?order=${committed.id}`
        })
      });
      const j = await r.json();
      if (j && j.status && j.data && j.data.authorization_url) {
        payment = { mode: "paystack", reference: j.data.reference, authorizationUrl: j.data.authorization_url };
      }
    } catch {
      /* gateway down: order stands, payment stays simulated */
    }
  }

  res.status(201).json({
    order: {
      id: committed.id,
      at: committed.at,
      items: committed.items,
      subtotalKobo: committed.subtotalKobo,
      deliveryKobo: committed.deliveryKobo,
      totalKobo: committed.totalKobo,
      cardLast4: committed.cardLast4,
      cardBrand: committed.cardBrand,
      customer: { name: committed.customer.name, email: committed.customer.email }
    },
    payment
  });
});

app.get("/api/orders/:id", (req, res) => {
  const db = store.data();
  const o = db.orders.find((x) => x.id === req.params.id);
  if (!o) return res.status(404).json({ error: "No such order." });
  res.json({
    order: {
      id: o.id,
      at: o.at,
      items: o.items,
      subtotalKobo: o.subtotalKobo,
      deliveryKobo: o.deliveryKobo,
      totalKobo: o.totalKobo,
      cardLast4: o.cardLast4,
      customer: { name: o.customer.name, city: o.customer.city, state: o.customer.state }
    }
  });
});

/* ------------------------------------------------------------------ *
 *  static + errors
 * ------------------------------------------------------------------ */

app.use(
  express.static(path.join(__dirname, "public"), {
    maxAge: "1h",
    setHeaders(res, filePath) {
      if (filePath.endsWith(".html")) res.setHeader("Cache-Control", "no-cache");
    }
  })
);

app.use((req, res) => {
  if (req.path.startsWith("/api/")) return res.status(404).json({ error: "Unknown endpoint." });
  res.status(404).sendFile(path.join(__dirname, "public", "404.html"));
});

app.use((err, req, res, next) => {
  if (err && err.type === "entity.parse.failed") {
    return res.status(400).json({ error: "Body is not valid JSON." });
  }
  console.error("[error]", err);
  res.status(500).json({ error: "Something broke on the server." });
});

/* ------------------------------------------------------------------ *
 *  boot
 * ------------------------------------------------------------------ */

await store.init();
app.listen(PORT, () => {
  const db = store.data();
  console.log(
    `IRONWOOD & ASH  ->  http://localhost:${PORT}  |  ` +
    `${db.products.length} products, ${db.orders.length} orders  |  ` +
    `payment: ${PAYSTACK_KEY ? "paystack" : "simulated"}`
  );
});
