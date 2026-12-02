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
app.use(express.json({
  limit: "64kb",
  // Paystack signs the raw bytes, not the parsed object. Keep them.
  verify: (req, res, buf) => { req.rawBody = buf; }
}));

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

function publicOrder(o) {
  return {
    id: o.id,
    status: o.status,
    at: o.at,
    paidAt: o.paidAt || null,
    items: o.items,
    subtotalKobo: o.subtotalKobo,
    deliveryKobo: o.deliveryKobo,
    totalKobo: o.totalKobo,
    chargedKobo: o.chargedKobo ?? null,
    feesKobo: o.feesKobo ?? null,
    cardLast4: o.cardLast4,
    cardBrand: o.cardBrand,
    paymentMode: o.paymentMode,
    customer: { name: o.customer.name, email: o.customer.email, city: o.customer.city, state: o.customer.state }
  };
}

/* ------------------------------------------------------------------ *
 *  accounts + sessions
 *
 *  Passwords are hashed with scrypt from node:crypto — memory-hard, no
 *  dependency, and the parameters are recorded alongside each hash so they
 *  can be raised later without invalidating existing accounts.
 *
 *  Session tokens are stored as SHA-256 digests. A copy of db.json therefore
 *  cannot be replayed as a live login.
 * ------------------------------------------------------------------ */

const SESSION_COOKIE = "ia_session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

function hashPassword(password, saltHex) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(
      password,
      Buffer.from(saltHex, "hex"),
      SCRYPT.keylen,
      { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 64 * 1024 * 1024 },
      (err, key) => (err ? reject(err) : resolve(key))
    );
  });
}

function digest(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function readCookie(req, name) {
  const raw = req.headers.cookie;
  if (!raw) return "";
  for (const part of raw.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) {
      try { return decodeURIComponent(part.slice(eq + 1).trim()); } catch { return ""; }
    }
  }
  return "";
}

function setSessionCookie(req, res, token, maxAgeMs) {
  const bits = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.max(0, Math.floor(maxAgeMs / 1000))}`
  ];
  /* Render terminates TLS, so req.secure is true there. Local http dev has no
     NODE_ENV=production and therefore still gets a usable cookie. */
  if (req.secure || process.env.NODE_ENV === "production") bits.push("Secure");
  res.setHeader("Set-Cookie", bits.join("; "));
}

function publicAccount(a) {
  if (!a) return null;
  return { id: a.id, name: a.name, email: a.email, createdAt: a.createdAt };
}

function sessionAccount(req) {
  const token = readCookie(req, SESSION_COOKIE);
  if (!token || token.length > 200) return null;
  const h = digest(token);
  const db = store.data();
  const s = db.sessions.find((x) => x.tokenHash === h);
  if (!s) return null;
  if (Date.parse(s.expiresAt) <= Date.now()) return null;
  return db.accounts.find((x) => x.id === s.accountId) || null;
}

app.use((req, res, next) => {
  req.account = sessionAccount(req);
  next();
});

async function issueSession(accountId, req) {
  const token = crypto.randomBytes(32).toString("base64url");
  const now = Date.now();
  await store.mutate((db) => {
    /* Prune on write rather than on a timer — cheap, and it cannot run while
       the process is asleep. */
    db.sessions = db.sessions.filter((s) => Date.parse(s.expiresAt) > now);
    db.sessions.push({
      tokenHash: digest(token),
      accountId,
      at: new Date(now).toISOString(),
      expiresAt: new Date(now + SESSION_TTL_MS).toISOString(),
      ip: req.ip || "",
      ua: String(req.get("user-agent") || "").slice(0, 160)
    });
    /* One account, many devices is fine; 40 is a sane ceiling. */
    const mine = db.sessions.filter((s) => s.accountId === accountId);
    if (mine.length > 40) {
      const drop = new Set(mine.slice(0, mine.length - 40).map((s) => s.tokenHash));
      db.sessions = db.sessions.filter((s) => !drop.has(s.tokenHash));
    }
  });
  return token;
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i;

app.post("/api/auth/register", async (req, res) => {
  const { name, email, password } = req.body || {};
  const cleanName = isStr(name) ? name.trim().slice(0, 80) : "";
  const cleanEmail = isStr(email) ? email.trim().toLowerCase().slice(0, 160) : "";
  const pass = typeof password === "string" ? password : "";

  if (cleanName.length < 2) return res.status(400).json({ error: "Enter your name." });
  if (!EMAIL_RE.test(cleanEmail)) return res.status(400).json({ error: "That email looks off." });
  if (pass.length < 8) return res.status(400).json({ error: "Password needs at least 8 characters." });
  if (pass.length > 200) return res.status(400).json({ error: "Password is too long." });

  if (store.data().accounts.some((a) => a.email === cleanEmail)) {
    return res.status(409).json({ error: "An account with that email already exists." });
  }

  const salt = crypto.randomBytes(16).toString("hex");
  const key = await hashPassword(pass, salt);

  let account;
  try {
    account = await store.mutate((db) => {
      /* Re-check inside the write lock: two registrations for the same address
         can race between the read above and this commit. */
      if (db.accounts.some((a) => a.email === cleanEmail)) {
        throw Object.assign(new Error("duplicate"), { status: 409 });
      }
      const a = {
        id: "ac_" + crypto.randomBytes(8).toString("hex"),
        name: cleanName,
        email: cleanEmail,
        salt,
        hash: key.toString("hex"),
        scrypt: { ...SCRYPT },
        createdAt: new Date().toISOString(),
        lastLoginAt: null
      };
      db.accounts.push(a);
      return a;
    });
  } catch (err) {
    if (err.status === 409) return res.status(409).json({ error: "An account with that email already exists." });
    throw err;
  }

  const token = await issueSession(account.id, req);
  setSessionCookie(req, res, token, SESSION_TTL_MS);
  res.status(201).json({ account: publicAccount(account) });
});

app.post("/api/auth/login", async (req, res) => {
  const ip = req.ip || req.socket.remoteAddress || "unknown";
  if (!loginAllowed(ip)) {
    return res.status(429).json({ error: "Too many sign-in attempts. Wait fifteen minutes." });
  }

  const { email, password } = req.body || {};
  const cleanEmail = isStr(email) ? email.trim().toLowerCase() : "";
  const pass = typeof password === "string" ? password : "";
  if (!cleanEmail || !pass) return res.status(400).json({ error: "Email and password are required." });

  const account = store.data().accounts.find((a) => a.email === cleanEmail);

  /* Always do the work. Answering faster for an unknown address turns the
     login form into an account-existence oracle. */
  const salt = account ? account.salt : "00".repeat(16);
  const key = await hashPassword(pass, salt);
  const expected = account ? Buffer.from(account.hash, "hex") : crypto.randomBytes(SCRYPT.keylen);
  const ok = account !== undefined && key.length === expected.length && crypto.timingSafeEqual(key, expected);

  if (!ok) return res.status(401).json({ error: "Email or password is wrong." });

  await store.mutate((db) => {
    const a = db.accounts.find((x) => x.id === account.id);
    if (a) a.lastLoginAt = new Date().toISOString();
  });

  const token = await issueSession(account.id, req);
  setSessionCookie(req, res, token, SESSION_TTL_MS);
  res.json({ account: publicAccount(account) });
});

app.post("/api/auth/logout", async (req, res) => {
  const token = readCookie(req, SESSION_COOKIE);
  if (token) {
    const h = digest(token);
    await store.mutate((db) => {
      db.sessions = db.sessions.filter((s) => s.tokenHash !== h);
    });
  }
  setSessionCookie(req, res, "", 0);
  res.json({ ok: true });
});

app.get("/api/auth/me", (req, res) => {
  res.json({ account: publicAccount(req.account) });
});

app.get("/api/account/orders", (req, res) => {
  if (!req.account) return res.status(401).json({ error: "Sign in to see your orders." });
  const orders = store
    .data()
    .orders.filter((o) => o.accountId === req.account.id)
    .sort((a, b) => new Date(b.at) - new Date(a.at))
    .slice(0, 50)
    .map(publicOrder);
  res.json({ orders });
});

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

/* naive in-memory throttle: 10 checkout attempts / 10 min / ip.
   Separate from the review map — a review spammer should not be able to
   spend a buyer's checkout budget. */
const checkoutHits = new Map();
function checkoutAllowed(ip) {
  const now = Date.now();
  const win = 10 * 60 * 1000;
  const arr = (checkoutHits.get(ip) || []).filter((t) => now - t < win);
  if (arr.length >= 10) { checkoutHits.set(ip, arr); return false; }
  arr.push(now);
  checkoutHits.set(ip, arr);
  if (checkoutHits.size > 5000) checkoutHits.clear();
  return true;
}

/* 12 sign-in attempts / 15 min / ip. Loose enough for a typo, tight enough
   that an online guessing run is a waste of the attacker's afternoon. */
const loginHits = new Map();
function loginAllowed(ip) {
  const now = Date.now();
  const win = 15 * 60 * 1000;
  const arr = (loginHits.get(ip) || []).filter((t) => now - t < win);
  if (arr.length >= 12) { loginHits.set(ip, arr); return false; }
  arr.push(now);
  loginHits.set(ip, arr);
  if (loginHits.size > 5000) loginHits.clear();
  return true;
}

/* ------------------------------------------------------------------ *
 *  health + meta
 * ------------------------------------------------------------------ */

app.get("/api/health", (req, res) => {
  const db = store.data();
  const paid = db.orders.filter((o) => o.status === "paid");
  res.json({
    ok: true,
    service: "ironwood-ash",
    products: db.products.length,
    orders: db.orders.length,
    pending: db.orders.filter((o) => o.status === "pending").length,
    paidOrders: paid.length,
    collectedKobo: paid.reduce((s, o) => s + o.totalKobo, 0),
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
    accountId: req.account ? req.account.id : null,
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

  /* Purchase requires an account. An order with nobody attached is an order
     nobody can look up, refund, or ask about later. */
  if (!req.account) {
    return res.status(401).json({ error: "Sign in or create an account to place an order." });
  }

  const { items, customer, card } = req.body || {};

  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: "Cart is empty." });
  }
  if (items.length > 40) {
    return res.status(400).json({ error: "Too many distinct items in one order." });
  }

  /* --- checkout throttle ---------------------------------------------
     A pending order holds stock for 30 minutes, so an unthrottled checkout
     is an inventory-lockup lever: one script could reserve the catalogue
     and leave real buyers looking at empty shelves. Two gates — a rate on
     attempts, and a ceiling on how many live holds one address may have. */
  const ip = req.ip || req.socket.remoteAddress || "unknown";
  if (!checkoutAllowed(ip)) {
    return res.status(429).json({ error: "Too many checkout attempts. Wait a few minutes and try again." });
  }
  const liveHolds = db.orders.filter(
    (o) => o.ip === ip && o.status === "pending" && o.held === true
  ).length;
  if (liveHolds >= 5) {
    return res.status(429).json({
      error: "You already have five unpaid orders waiting. Finish one, or let one expire first."
    });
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

  /* --- commit ---------------------------------------------------------
     Stock is held the moment the order is created, inside the same lock that
     checked it. Two checkouts for the last unit cannot both pass that gate,
     so a buyer is never charged for something already gone.

     Simulated mode: the hold is permanent and the order is born "paid".
     Real gateway: the hold expires after 30 minutes if nobody pays, and the
     reconciliation sweep puts the units back on the shelf. */

  const realGateway = Boolean(PAYSTACK_KEY);
  const id = orderId();
  const brand = number.startsWith("4") ? "visa" : number.startsWith("5") ? "mastercard" : "card";
  const HOLD_MS = 30 * 60 * 1000;

  let committed;
  try {
    committed = await store.mutate((db) => {
      for (const line of lines) {
        const p = db.products.find((x) => x.id === line.id);
        if (!p || p.stock < line.qty) {
          throw Object.assign(new Error("stock changed"), { status: 409, line });
        }
      }
      for (const line of lines) db.products.find((x) => x.id === line.id).stock -= line.qty;

      const order = {
        id,
        status: realGateway ? "pending" : "paid",
        at: new Date().toISOString(),
        paidAt: realGateway ? null : new Date().toISOString(),
        held: realGateway,
        holdExpiresAt: realGateway ? new Date(Date.now() + HOLD_MS).toISOString() : null,
        items: lines,
        subtotalKobo: subtotal,
        deliveryKobo: delivery,
        totalKobo: total,
        customer: { name, email, phone, address, city, state: region },
        accountId: req.account.id,
        ip,
        cardLast4: number.slice(-4),
        cardBrand: brand,
        paymentMode: realGateway ? "paystack" : "simulated",
        paystackReference: null,
        settledBy: realGateway ? null : "simulated"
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

  /* --- hand off to the gateway --- */
  let payment = { mode: "simulated", reference: committed.id, status: committed.status };

  if (realGateway) {
    payment = { mode: "paystack", reference: committed.id, status: "pending" };
    let initialized = null;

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
      if (!j || !j.status || !j.data || !j.data.authorization_url) {
        throw new Error((j && j.message) || `gateway returned ${r.status}`);
      }
      initialized = j.data;

      await store.mutate((db) => {
        const o = db.orders.find((x) => x.id === committed.id);
        o.paystackAccessCode = initialized.access_code || null;
        o.paystackReference = initialized.reference || null;
      });
      payment.authorizationUrl = initialized.authorization_url;
    } catch (err) {
      /* The buyer never reached the gateway, so the hold has no purpose.
         Release it now — the expiry sweep only watches pending orders, and a
         stranded hold would keep stock off the shelf for nothing. */
      const out = await release(committed.id, "unpaid");
      if (out.ok) {
        console.warn(`[checkout] ${committed.id} gateway init failed, hold released`);
      }
      await store.mutate((db) => {
        const o = db.orders.find((x) => x.id === committed.id);
        if (o) o.paymentError = String((err && err.message) || err).slice(0, 200);
      });
      return res.status(502).json({
        error: "The payment provider did not answer. Nothing was charged.",
        order: { id: committed.id, totalKobo: total, status: "unpaid" },
        payment: { mode: "paystack", reference: committed.id, status: "unpaid" }
      });
    }
  }

  res.status(201).json({ order: publicOrder(committed), payment });
});

app.get("/api/orders/:id", (req, res) => {
  const o = store.data().orders.find((x) => x.id === req.params.id);
  if (!o) return res.status(404).json({ error: "No such order." });
  res.json({ order: publicOrder(o) });
});

/**
 * Promote a pending order to paid. Stock was already held at creation, so this
 * only flips the flag — it must never decrement twice.
 *
 * Amount rules, in order of severity:
 *   - no amount at all            -> refuse, we cannot prove anything
 *   - requested_amount differs    -> refuse, the reference was reused
 *   - charged less than the total -> refuse, never settle short
 *   - charged more than the total -> accept, Paystack passed its fee to the
 *                                   buyer; the order total is still covered
 */
async function fulfil(reference, data, source) {
  return store.mutate((db) => {
    const o = db.orders.find((x) => x.id === reference);
    if (!o) return { ok: false, why: "unknown-reference" };
    if (o.status === "paid") return { ok: true, already: true, order: o };
    if (o.status === "refund_due") return { ok: false, why: "already-flagged-for-refund" };

    const charged = Number(data && data.amount);
    const requested = Number(data && data.requested_amount);
    const fees = Number(data && data.fees);

    if (!Number.isFinite(charged)) return { ok: false, why: "no-amount" };
    if (Number.isFinite(requested) && requested !== o.totalKobo) {
      return { ok: false, why: `requested-mismatch expected=${o.totalKobo} got=${requested}` };
    }
    if (charged < o.totalKobo) {
      return { ok: false, why: `underpaid expected=${o.totalKobo} got=${charged}` };
    }

    const stamp = {
      chargedKobo: charged,
      feesKobo: Number.isFinite(fees) ? fees : Math.max(0, charged - o.totalKobo),
      settledBy: source
    };

    /* The hold lapsed and the stock went back on the shelf, but the money
       arrived anyway. Try to take it again; if it is gone, flag the order for
       a refund rather than leaving a paid order nobody can fulfil. */
    if (o.status === "expired" || o.status === "unpaid") {
      const canRetake = o.items.every((line) => {
        const p = db.products.find((x) => x.id === line.id);
        return p && p.stock >= line.qty;
      });
      if (!canRetake) {
        Object.assign(o, stamp, { status: "refund_due", refundReason: "paid after the hold lapsed and stock was gone" });
        return { ok: false, why: "refund-due" };
      }
      for (const line of o.items) db.products.find((x) => x.id === line.id).stock -= line.qty;
      o.held = true;
    }

    /* Orders created before holds existed still need their stock taken now. */
    if (o.held !== true) {
      for (const line of o.items) {
        const p = db.products.find((x) => x.id === line.id);
        if (!p || p.stock < line.qty) return { ok: false, why: `out-of-stock ${line.id}` };
      }
      for (const line of o.items) db.products.find((x) => x.id === line.id).stock -= line.qty;
      o.held = true;
    }

    Object.assign(o, stamp, {
      status: "paid",
      paidAt: new Date().toISOString(),
      holdExpiresAt: null
    });
    return { ok: true, order: o };
  });
}

/**
 * Put a held order's stock back on the shelf. Idempotent: only an order that
 * is still holding can release.
 */
async function release(reference, reason) {
  return store.mutate((db) => {
    const o = db.orders.find((x) => x.id === reference);
    if (!o) return { ok: false, why: "unknown-reference" };
    if (o.status === "paid") return { ok: false, why: "already-paid" };
    if (o.held !== true) {
      o.status = reason;
      return { ok: true, already: true, order: o };
    }
    for (const line of o.items) {
      const p = db.products.find((x) => x.id === line.id);
      if (p) p.stock += line.qty;
    }
    o.held = false;
    o.holdExpiresAt = null;
    o.status = reason;
    return { ok: true, order: o };
  });
}

/* ------------------------------------------------------------------ *
 *  paystack webhook — the only thing that can say "the money arrived"
 * ------------------------------------------------------------------ */

app.post("/api/paystack/webhook", async (req, res) => {
  if (!PAYSTACK_KEY) return res.status(503).json({ error: "Payments are not configured." });

  const sent = String(req.get("x-paystack-signature") || "");
  const expected = crypto.createHmac("sha512", PAYSTACK_KEY).update(req.rawBody || Buffer.alloc(0)).digest("hex");
  const a = Buffer.from(sent, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    console.warn("[paystack] webhook rejected: bad signature");
    return res.status(401).json({ error: "Bad signature." });
  }

  const evt = req.body || {};
  if (evt.event !== "charge.success") return res.sendStatus(200);

  const data = evt.data || {};
  const ref = data.reference;
  if (!isStr(ref)) return res.sendStatus(200);

  const out = await fulfil(ref, data, "webhook");
  if (out.ok) {
    console.log(`[paystack] ${ref} ${out.already ? "already settled" : "settled"} — charged ${data.amount} kobo`);
  } else {
    console.warn(`[paystack] ${ref} not settled: ${out.why}`);
  }
  res.sendStatus(200);
});

/**
 * Belt and braces for a slow webhook: ask Paystack directly, using the
 * server-side secret. Never trust the amount the browser reports.
 */
app.get("/api/orders/:id/verify", async (req, res) => {
  const order = store.data().orders.find((x) => x.id === req.params.id);
  if (!order) return res.status(404).json({ error: "No such order." });
  if (order.status === "paid" || !PAYSTACK_KEY) return res.json({ order: publicOrder(order) });

  try {
    const r = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(order.id)}`, {
      headers: { Authorization: `Bearer ${PAYSTACK_KEY}` }
    });
    const j = await r.json();
    const d = j && j.data;
    if (j && j.status && d && d.status === "success") {
      const out = await fulfil(order.id, d, "verify");
      if (!out.ok) console.warn(`[paystack] verify ${order.id}: ${out.why}`);
    }
  } catch (err) {
    console.warn("[paystack] verify failed:", err && err.message);
  }

  const fresh = store.data().orders.find((x) => x.id === req.params.id);
  res.json({ order: publicOrder(fresh) });
});

/* ------------------------------------------------------------------ *
 *  admin — read-only order book. Disabled unless ADMIN_TOKEN is set.
 * ------------------------------------------------------------------ */

const ADMIN_TOKEN = process.env.ADMIN_TOKEN || "";

app.get("/api/admin/orders", (req, res) => {
  if (!ADMIN_TOKEN) return res.status(404).json({ error: "Unknown endpoint." });

  const sent = String(req.get("x-admin-token") || "");
  const a = Buffer.from(sent, "utf8");
  const b = Buffer.from(ADMIN_TOKEN, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({ error: "Bad admin token." });
  }

  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  const db = store.data();
  const orders = [...db.orders]
    .sort((x, y) => new Date(y.at) - new Date(x.at))
    .slice(0, limit)
    .map((o) => ({ ...publicOrder(o), settledBy: o.settledBy || null }));

  const paid = db.orders.filter((o) => o.status === "paid");
  res.json({
    totals: {
      orders: db.orders.length,
      paid: paid.length,
      pending: db.orders.filter((o) => o.status === "pending").length,
      unpaid: db.orders.filter((o) => o.status === "unpaid").length,
      collectedKobo: paid.reduce((s, o) => s + o.totalKobo, 0),
      paymentMode: PAYSTACK_KEY ? "paystack" : "simulated"
    },
    orders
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

/* ------------------------------------------------------------------ *
 *  reconciliation
 *
 *  A webhook is the fast path, but it is not the only one. If the buyer
 *  closes the tab before the callback fires, or the webhook never got
 *  configured, the order would sit pending forever. This sweep asks Paystack
 *  about every pending order older than 45 seconds and settles the ones that
 *  actually succeeded. Runs on boot and every five minutes.
 * ------------------------------------------------------------------ */

async function reconcilePending() {
  if (!PAYSTACK_KEY) return;

  const stale = store
    .data()
    .orders.filter((o) => o.status === "pending" && Date.now() - new Date(o.at).getTime() > 45000)
    .slice(0, 20);

  for (const order of stale) {
    try {
      const r = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(order.id)}`, {
        headers: { Authorization: `Bearer ${PAYSTACK_KEY}` }
      });
      const j = await r.json();
      const d = j && j.data;
      if (!(j && j.status && d && d.status === "success")) continue;

      const out = await fulfil(order.id, d, "reconcile");
      if (out.ok) console.log(`[reconcile] ${order.id} ${out.already ? "already settled" : "settled"}`);
      else console.warn(`[reconcile] ${order.id} not settled: ${out.why}`);
    } catch (err) {
      console.warn(`[reconcile] ${order.id} check failed:`, err && err.message);
    }
  }
}

/* ------------------------------------------------------------------ *
 *  hold expiry
 *
 *  Stock is held when the order is created so nobody can be charged for a
 *  sold-out item. The other half of that promise: an unpaid hold has to go
 *  back on the shelf. Ask Paystack one last time first — a slow success
 *  should settle, not be discarded. A failed lookup keeps the hold and
 *  retries on the next sweep rather than guessing.
 * ------------------------------------------------------------------ */

async function releaseExpiredHolds() {
  if (!PAYSTACK_KEY) return;

  const expired = store
    .data()
    .orders.filter(
      (o) =>
        o.status === "pending" &&
        o.held === true &&
        o.holdExpiresAt &&
        Date.parse(o.holdExpiresAt) < Date.now()
    )
    .slice(0, 20);

  for (const order of expired) {
    try {
      const r = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(order.id)}`, {
        headers: { Authorization: `Bearer ${PAYSTACK_KEY}` }
      });
      const j = await r.json();
      const d = j && j.data;
      if (j && j.status && d && d.status === "success") {
        const out = await fulfil(order.id, d, "reconcile");
        if (out.ok) console.log(`[hold] ${order.id} paid late, settled`);
        else console.warn(`[hold] ${order.id} paid late, not settled: ${out.why}`);
        continue;
      }
    } catch (err) {
      console.warn(`[hold] ${order.id} lookup failed, keeping hold:`, err && err.message);
      continue;
    }

    const out = await release(order.id, "expired");
    if (out.ok) console.log(`[hold] ${order.id} expired, stock released`);
    else console.warn(`[hold] ${order.id} release failed: ${out.why}`);
  }
}

setTimeout(() => { reconcilePending().catch(() => {}); }, 20000).unref();
setInterval(() => { reconcilePending().catch(() => {}); }, 5 * 60 * 1000).unref();
setTimeout(() => { releaseExpiredHolds().catch(() => {}); }, 40000).unref();
setInterval(() => { releaseExpiredHolds().catch(() => {}); }, 5 * 60 * 1000).unref();
