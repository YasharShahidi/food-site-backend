"use strict";

require("dotenv").config();

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const bcrypt = require("bcryptjs");
const Database = require("better-sqlite3");
const express = require("express");
const rateLimit = require("express-rate-limit").rateLimit;
const session = require("express-session");
const helmet = require("helmet");

const app = express();
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || "127.0.0.1";
const isProduction = process.env.NODE_ENV === "production";
const secureCookies = isProduction && process.env.LOCAL_HTTP !== "1";
const dataDirectory = path.resolve(__dirname, process.env.DATA_DIR || ".data");
const adminPagePath = path.join(__dirname, "admin.html");
const adminScriptPath = path.join(__dirname, "admin.js");
const accountPagePath = path.join(__dirname, "account.html");
const accountScriptPath = path.join(__dirname, "account.js");
const deliveryMapScriptPath = path.join(__dirname, "delivery-map.js");
const deliveryMapStylesPath = path.join(__dirname, "delivery-map.css");
const sitePageCandidates = [
  path.join(__dirname, "Food-Site.html"),
  path.resolve(__dirname, "..", "Food-Site.html")
];
const sitePagePath = sitePageCandidates.find(candidate => fs.existsSync(candidate));
const sessionSecret = process.env.SESSION_SECRET || "";
const adminUsername = process.env.ADMIN_USERNAME || "";
const adminPasswordHash = process.env.ADMIN_PASSWORD_HASH || "";
const encryptionKey = Buffer.from(process.env.DATA_ENCRYPTION_KEY || "", "base64");

if (Number(process.versions.node.split(".")[0]) < 20) {
  throw new Error("Node.js 20 or later is required. Do not use this service with an unsupported runtime.");
}
if (sessionSecret.length < 32) {
  throw new Error("Set SESSION_SECRET to a random value of at least 32 characters.");
}
if (encryptionKey.length !== 32) {
  throw new Error("Set DATA_ENCRYPTION_KEY to a base64-encoded 32-byte key.");
}
if (!adminUsername || !/^\$2[aby]\$\d{2}\$/.test(adminPasswordHash)) {
  throw new Error("Set ADMIN_USERNAME and a bcrypt ADMIN_PASSWORD_HASH before starting the service.");
}
if (!sitePagePath) {
  throw new Error(`Website file not found. Place Food-Site.html at ${sitePageCandidates[0]} or ${sitePageCandidates[1]}.`);
}

fs.mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });
const database = new Database(path.join(dataDirectory, "orders.sqlite"));
database.pragma("journal_mode = WAL");
database.pragma("foreign_keys = ON");
database.exec(`
  CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reference TEXT NOT NULL UNIQUE,
    customer_name TEXT NOT NULL,
    customer_phone TEXT NOT NULL,
    delivery_address TEXT NOT NULL,
    items_json TEXT NOT NULL,
    subtotal_cents INTEGER NOT NULL,
    discount_cents INTEGER NOT NULL,
    delivery_cents INTEGER NOT NULL,
    total_cents INTEGER NOT NULL,
    promo_code TEXT,
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending', 'preparing', 'dispatched', 'delivered', 'cancelled')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS delivery_trips (
    order_id INTEGER PRIMARY KEY,
    destination_id TEXT NOT NULL,
    dispatched_at TEXT NOT NULL,
    delivered_at TEXT,
    FOREIGN KEY(order_id) REFERENCES orders(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS sessions (
    sid TEXT PRIMARY KEY,
    sess TEXT NOT NULL,
    expire INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS customers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    phone TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    loyalty_points INTEGER NOT NULL DEFAULT 0,
    referral_code TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS customer_addresses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id INTEGER NOT NULL,
    label TEXT NOT NULL,
    address TEXT NOT NULL,
    is_default INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY(customer_id) REFERENCES customers(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS customer_sessions (
    token_hash TEXT PRIMARY KEY,
    customer_id INTEGER NOT NULL,
    expire INTEGER NOT NULL,
    FOREIGN KEY(customer_id) REFERENCES customers(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS inventory (
    item_id TEXT PRIMARY KEY,
    quantity INTEGER,
    available INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS promos (
    code TEXT PRIMARY KEY,
    percent_off INTEGER NOT NULL,
    active INTEGER NOT NULL DEFAULT 1
  );
  CREATE INDEX IF NOT EXISTS sessions_expire_idx ON sessions(expire);
  CREATE INDEX IF NOT EXISTS customer_addresses_customer_idx ON customer_addresses(customer_id);
  CREATE INDEX IF NOT EXISTS customer_sessions_expire_idx ON customer_sessions(expire);
  INSERT OR IGNORE INTO promos (code, percent_off, active) VALUES ('FLAME10', 10, 1);
`);
for (const [column, definition] of [
  ["customer_id", "INTEGER"], ["delivery_mode", "TEXT"], ["scheduled_at", "TEXT"]
]) {
  const exists = database.prepare("PRAGMA table_info(orders)").all().some(row => row.name === column);
  if (!exists) database.exec(`ALTER TABLE orders ADD COLUMN ${column} ${definition}`);
}

class SqliteSessionStore extends session.Store {
  constructor(db) {
    super();
    this.database = db;
    this.getStatement = db.prepare("SELECT sess, expire FROM sessions WHERE sid = ?");
    this.setStatement = db.prepare(`
      INSERT INTO sessions (sid, sess, expire) VALUES (?, ?, ?)
      ON CONFLICT(sid) DO UPDATE SET sess = excluded.sess, expire = excluded.expire
    `);
    this.touchStatement = db.prepare("UPDATE sessions SET expire = ? WHERE sid = ?");
    this.destroyStatement = db.prepare("DELETE FROM sessions WHERE sid = ?");
    this.cleanupTimer = setInterval(() => {
      try {
        db.prepare("DELETE FROM sessions WHERE expire <= ?").run(Date.now());
      } catch (error) {
        console.error("Unable to clean expired admin sessions:", error);
      }
    }, 15 * 60 * 1000);
    this.cleanupTimer.unref();
  }

  get(sid, callback) {
    try {
      const row = this.getStatement.get(sid);
      if (!row || row.expire <= Date.now()) return callback(null, null);
      callback(null, JSON.parse(row.sess));
    } catch (error) {
      callback(error);
    }
  }

  set(sid, sessionData, callback = () => {}) {
    try {
      const cookieExpiry = sessionData.cookie && sessionData.cookie.expires
        ? Date.parse(sessionData.cookie.expires)
        : Date.now() + 8 * 60 * 60 * 1000;
      this.setStatement.run(sid, JSON.stringify(sessionData), cookieExpiry);
      callback(null);
    } catch (error) {
      callback(error);
    }
  }

  touch(sid, sessionData, callback = () => {}) {
    try {
      const cookieExpiry = sessionData.cookie && sessionData.cookie.expires
        ? Date.parse(sessionData.cookie.expires)
        : Date.now() + 8 * 60 * 60 * 1000;
      this.touchStatement.run(cookieExpiry, sid);
      callback(null);
    } catch (error) {
      callback(error);
    }
  }

  destroy(sid, callback = () => {}) {
    try {
      this.destroyStatement.run(sid);
      callback(null);
    } catch (error) {
      callback(error);
    }
  }

  close() {
    clearInterval(this.cleanupTimer);
  }
}
const sessionStore = new SqliteSessionStore(database);

app.disable("x-powered-by");
if (process.env.TRUST_PROXY === "1") app.set("trust proxy", 1);
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      baseUri: ["'self'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],
      formAction: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      fontSrc: ["'self'", "https://fonts.gstatic.com"],
      imgSrc: ["'self'", "data:", "https://images.unsplash.com"],
      connectSrc: ["'self'"]
    }
  },
  referrerPolicy: { policy: "no-referrer" }
}));
app.use(express.json({ limit: "32kb", type: "application/json" }));
app.use(session({
  name: "flame_admin",
  secret: sessionSecret,
  store: sessionStore,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: secureCookies,
    sameSite: "strict",
    maxAge: 8 * 60 * 60 * 1000
  }
}));

function createLoginLimiter() {
  return rateLimit({
    windowMs: 5 * 60 * 1000,
    limit: 60,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    message: { error: "تعداد تلاش‌های ناموفق بیش از حد مجاز است. چند دقیقه بعد دوباره تلاش کنید." }
  });
}
const customerRegistrationLimiter = createLoginLimiter();
const customerLoginLimiter = createLoginLimiter();
const adminLoginLimiter = createLoginLimiter();
const orderLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  limit: 60,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: { error: "Too many order attempts. Please try again later." }
});
const menu = {
  "double-smash": { name: "The Double Smash", price: 1300, category: "Burgers" },
  "green-chile": { name: "Green Chile Crunch", price: 1400, category: "Burgers" },
  "smoky-bbq": { name: "Smokehouse BBQ", price: 1450, category: "Burgers" },
  "mushroom-swiss": { name: "Mushroom Swiss Melt", price: 1550, category: "Burgers" },
  "jalapeno-bacon": { name: "Jalapeño Bacon Stack", price: 1600, category: "Burgers" },
  "hot-honey": { name: "Hot Honey Bird", price: 1200, category: "Chicken" },
  "crispy-chicken": { name: "The Crispy Classic", price: 1100, category: "Chicken" },
  "crispy-tenders": { name: "Golden Chicken Tenders", price: 1050, category: "Chicken" },
  "buffalo-chicken": { name: "Buffalo Heat Sandwich", price: 1250, category: "Chicken" },
  "grilled-chicken-wrap": { name: "Green Garden Chicken Wrap", price: 1300, category: "Chicken" },
  "loaded-fries": { name: "Dirty Bird Fries", price: 900, category: "Fries" },
  "truffle-fries": { name: "Truffle Parmesan Fries", price: 800, category: "Fries" },
  "chili-cheese-fries": { name: "Chili Cheese Fries", price: 1100, category: "Fries" },
  "sweet-potato-fries": { name: "Crispy Sweet Potato Fries", price: 850, category: "Fries" },
  "shake": { name: "Brown Butter Shake", price: 700, category: "Shakes" },
  "choco-cookie": { name: "Skillet Cookie", price: 800, category: "Shakes" },
  "strawberry-shake": { name: "Strawberry Cloud Shake", price: 750, category: "Shakes" },
  "salted-caramel-shake": { name: "Salted Caramel Shake", price: 780, category: "Shakes" },
  "brownie-sundae": { name: "Warm Brownie Sundae", price: 900, category: "Shakes" },
  "garden-salad": { name: "Market Garden Salad", price: 950, category: "Salads" },
  "caesar-salad": { name: "Crispy Caesar Bowl", price: 1050, category: "Salads" },
  "onion-rings": { name: "Buttermilk Onion Rings", price: 700, category: "Sides" },
  "mac-cheese": { name: "Creamy Mac & Cheese", price: 850, category: "Sides" },
  "fresh-lemonade": { name: "Fresh Pressed Lemonade", price: 450, category: "Drinks" },
  "peach-iced-tea": { name: "Peach Garden Iced Tea", price: 400, category: "Drinks" },
  "classic-smash": { name: "The Classic Smash", price: 1100, category: "Burgers" }
};
const menuExtras = {
  "Extra American cheese": 100,
  "Crispy bacon": 200,
  "Pickled jalapeños": 75,
  "Extra sauce on the side": 50,
  "Add a little heat": 0
};
const builderPrices = {
  bun: { Brioche: 0, "Potato bun": 50 },
  patty: { Single: 0, Double: 400, Triple: 800 },
  cheese: { American: 0, "Smoked cheddar": 75, "No cheese": 0 },
  topping: { "Pickled jalapeños": 75, "Crispy onions": 100 },
  sauce: { "Flame sauce": 0, "Green goddess": 0, "No sauce": 0 }
};
const orderStatuses = new Set(["pending", "preparing", "dispatched", "delivered", "cancelled"]);
const deliverySimulationDurationMs = Math.max(1000, Math.min(300000, Number(process.env.DELIVERY_SIMULATION_DURATION_MS) || 60000));
const deliveryOrigin = { x: 12, y: 52, label: "رستوران فلیم اَند کرافت" };
const deliveryStops = [
  {
    id: "market-square", label: "میدان بازار", address: "مقصد فرضی — میدان بازار",
    x: 83, y: 24,
    route: [{ x: 12, y: 52 }, { x: 23, y: 53 }, { x: 28, y: 34 }, { x: 49, y: 34 }, { x: 52, y: 20 }, { x: 76, y: 20 }, { x: 83, y: 24 }]
  },
  {
    id: "river-walk", label: "پیاده‌راه رود", address: "مقصد فرضی — پیاده‌راه رود",
    x: 84, y: 78,
    route: [{ x: 12, y: 52 }, { x: 26, y: 52 }, { x: 31, y: 68 }, { x: 53, y: 68 }, { x: 58, y: 82 }, { x: 77, y: 82 }, { x: 84, y: 78 }]
  },
  {
    id: "old-town", label: "محلهٔ قدیمی", address: "مقصد فرضی — محلهٔ قدیمی",
    x: 20, y: 20,
    route: [{ x: 12, y: 52 }, { x: 25, y: 52 }, { x: 27, y: 39 }, { x: 18, y: 34 }, { x: 20, y: 20 }]
  },
  {
    id: "craft-quarter", label: "محلهٔ کرفت", address: "مقصد فرضی — محلهٔ کرفت",
    x: 20, y: 82,
    route: [{ x: 12, y: 52 }, { x: 28, y: 52 }, { x: 31, y: 68 }, { x: 22, y: 72 }, { x: 20, y: 82 }]
  }
];
const allowedTransitions = {
  pending: new Set(["preparing", "cancelled"]),
  preparing: new Set(["dispatched", "cancelled"]),
  dispatched: new Set(),
  delivered: new Set(),
  cancelled: new Set()
};
const insertOrder = database.prepare(`
  INSERT INTO orders (
    reference, customer_name, customer_phone, delivery_address, items_json,
    subtotal_cents, discount_cents, delivery_cents, total_cents, promo_code,
    customer_id, delivery_mode, scheduled_at, created_at, updated_at
  ) VALUES (
    @reference, @customer_name, @customer_phone, @delivery_address, @items_json,
    @subtotal_cents, @discount_cents, @delivery_cents, @total_cents, @promo_code,
    @customer_id, @delivery_mode, @scheduled_at, @created_at, @updated_at
  )
`);
const listOrders = database.prepare("SELECT * FROM orders ORDER BY created_at DESC LIMIT 300");
const getOrder = database.prepare("SELECT * FROM orders WHERE id = ?");
const setOrderStatus = database.prepare("UPDATE orders SET status = ?, updated_at = ? WHERE id = ?");
const getDeliveryTrip = database.prepare("SELECT * FROM delivery_trips WHERE order_id = ?");
const createDeliveryTrip = database.prepare("INSERT INTO delivery_trips (order_id, destination_id, dispatched_at) VALUES (?, ?, ?)");
const finishDeliveryTrip = database.prepare("UPDATE delivery_trips SET delivered_at = ? WHERE order_id = ? AND delivered_at IS NULL");
const getPublicOrderStatus = database.prepare("SELECT reference, status, created_at, updated_at FROM orders WHERE reference = ?");

function sendError(response, status, message) {
  response.status(status).json({ error: message });
}

function positionAlongRoute(route, progress) {
  const segments = [];
  let totalLength = 0;
  for (let index = 1; index < route.length; index += 1) {
    const start = route[index - 1];
    const end = route[index];
    const length = Math.hypot(end.x - start.x, end.y - start.y);
    segments.push({ start, end, length });
    totalLength += length;
  }
  let remaining = totalLength * progress;
  for (const segment of segments) {
    if (remaining <= segment.length) {
      const ratio = segment.length === 0 ? 1 : remaining / segment.length;
      return {
        x: segment.start.x + (segment.end.x - segment.start.x) * ratio,
        y: segment.start.y + (segment.end.y - segment.start.y) * ratio
      };
    }
    remaining -= segment.length;
  }
  return route[route.length - 1];
}

function deliveryTrackingFor(order) {
  if (!["dispatched", "delivered"].includes(order.status)) return null;
  let trip = getDeliveryTrip.get(order.id);
  if (!trip && order.status === "dispatched") {
    const destination = deliveryStops[(order.id - 1) % deliveryStops.length];
    createDeliveryTrip.run(order.id, destination.id, order.updated_at);
    trip = getDeliveryTrip.get(order.id);
  }
  if (!trip) return null;

  const destination = deliveryStops.find(stop => stop.id === trip.destination_id);
  if (!destination) throw new Error(`Unknown delivery destination: ${trip.destination_id}`);
  const dispatchedAtMs = new Date(trip.dispatched_at).getTime();
  const elapsedMs = Math.max(0, Date.now() - dispatchedAtMs);
  const progress = trip.delivered_at ? 1 : Math.min(1, elapsedMs / deliverySimulationDurationMs);
  if (progress === 1 && !trip.delivered_at) {
    const deliveredAt = new Date().toISOString();
    finishDeliveryTrip.run(deliveredAt, order.id);
    setOrderStatus.run("delivered", deliveredAt, order.id);
    order.status = "delivered";
    order.updated_at = deliveredAt;
    trip = getDeliveryTrip.get(order.id);
  }

  const locationLabel = progress >= 1
    ? "پیک به مقصد فرضی رسید"
    : progress < 0.25
      ? "در مسیر خروج از رستوران"
      : progress < 0.55
        ? "در خیابان‌های مرکزی"
        : progress < 0.82
          ? "نزدیک‌شدن به محلهٔ مقصد"
          : "در خیابان مقصد";
  return {
    status: order.status,
    origin: deliveryOrigin,
    destination: { id: destination.id, label: destination.label, address: destination.address, x: destination.x, y: destination.y },
    route: destination.route,
    courier: positionAlongRoute(destination.route, progress),
    progress: Math.round(progress * 100),
    etaSeconds: Math.max(0, Math.ceil((deliverySimulationDurationMs - elapsedMs) / 1000)),
    locationLabel,
    dispatchedAt: trip.dispatched_at,
    deliveredAt: trip.delivered_at,
    simulation: true
  };
}

function encryptPrivateValue(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey, iv);
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return `v1.${iv.toString("base64")}.${cipher.getAuthTag().toString("base64")}.${ciphertext.toString("base64")}`;
}

function decryptPrivateValue(value) {
  const [version, encodedIv, encodedTag, encodedCiphertext] = value.split(".");
  if (version !== "v1" || !encodedIv || !encodedTag || !encodedCiphertext) {
    throw new Error("Encrypted customer data has an unsupported format.");
  }
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey, Buffer.from(encodedIv, "base64"));
  decipher.setAuthTag(Buffer.from(encodedTag, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(encodedCiphertext, "base64")),
    decipher.final()
  ]).toString("utf8");
}

function normalizeOrderItem(input) {
  if (!input || typeof input !== "object" || !Number.isInteger(input.qty) || input.qty < 1 || input.qty > 20) {
    throw new Error("Invalid item quantity.");
  }
  const details = typeof input.details === "string" ? input.details.trim() : "";
  if (details.length > 300) throw new Error("Invalid item options.");

  if (input.id === "midday-combo") {
    if (details !== "Smash burger, fries & house lemonade") throw new Error("Invalid combo options.");
    return { name: "Midday Melt-Down Combo", qty: input.qty, unitPrice: 1600, details };
  }
  if (input.id === "your-burger") {
    const choices = details.split(", ").filter(Boolean);
    const selected = { topping: [] };
    for (const choice of choices) {
      let group = null;
      for (const [groupName, prices] of Object.entries(builderPrices)) {
        if (Object.hasOwn(prices, choice)) group = groupName;
      }
      if (!group) throw new Error("Invalid custom burger options.");
      if (group === "topping") {
        if (selected.topping.includes(choice)) throw new Error("Invalid custom burger options.");
        selected.topping.push(choice);
      } else {
        if (selected[group]) throw new Error("Invalid custom burger options.");
        selected[group] = choice;
      }
    }
    if (!selected.bun || !selected.patty || !selected.cheese || !selected.sauce || choices.length < 4 || choices.length > 6) {
      throw new Error("Choose valid options for your custom burger.");
    }
    const unitPrice = 1200
      + ["bun", "patty", "cheese", "sauce"].reduce((sum, group) => sum + builderPrices[group][selected[group]], 0)
      + selected.topping.reduce((sum, choice) => sum + builderPrices.topping[choice], 0);
    return { name: "Your Custom Burger", qty: input.qty, unitPrice, details: choices.join(", ") };
  }

  const product = menu[input.id];
  if (!product) throw new Error("An item in your cart is not available.");
  const selectedExtras = details && details !== "Made fresh to order" ? details.split(", ") : [];
  const allowedExtras = product.category === "Burgers"
    ? ["Extra American cheese", "Crispy bacon", "Pickled jalapeños"]
    : ["Extra sauce on the side", "Add a little heat"];
  if (selectedExtras.some((extra, index) =>
    !allowedExtras.includes(extra) || selectedExtras.indexOf(extra) !== index
  )) {
    throw new Error("Invalid product options.");
  }
  const unitPrice = product.price + selectedExtras.reduce((sum, extra) => sum + menuExtras[extra], 0);
  return { name: product.name, qty: input.qty, unitPrice, details: selectedExtras.join(", ") };
}

function requireAdmin(request, response, next) {
  if (!request.session.admin) return sendError(response, 401, "Please sign in to access restaurant orders.");
  next();
}

function requireCsrf(request, response, next) {
  const token = request.get("x-csrf-token");
  if (!token || !request.session.csrfToken || token !== request.session.csrfToken) {
    return sendError(response, 403, "Your session expired. Refresh the page and try again.");
  }
  next();
}

app.get("/healthz", (request, response) => response.json({ status: "ok" }));
app.get("/", (request, response) => response.sendFile(sitePagePath));
app.get("/cart/:code", (request, response) => response.sendFile(sitePagePath));
app.get("/account", (request, response) => {
  response.set("Cache-Control", "no-store");
  response.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  response.sendFile(accountPagePath);
});
app.get("/account.js", (request, response) => {
  response.set("Cache-Control", "no-store");
  response.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  response.sendFile(accountScriptPath);
});
app.get("/admin", (request, response) => {
  response.set("Cache-Control", "no-store");
  response.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  response.sendFile(adminPagePath);
});
app.get("/admin.js", (request, response) => {
  response.set("Cache-Control", "no-store");
  response.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  response.sendFile(adminScriptPath);
});
app.get("/delivery-map.js", (request, response) => {
  response.set("Cache-Control", "no-store");
  response.sendFile(deliveryMapScriptPath);
});
app.get("/delivery-map.css", (request, response) => {
  response.set("Cache-Control", "no-store");
  response.sendFile(deliveryMapStylesPath);
});

const customerCookieName = "flame_customer";
const customerSessionTable = database.prepare("SELECT customer_id, expire FROM customer_sessions WHERE token_hash = ?");
const deleteCustomerSession = database.prepare("DELETE FROM customer_sessions WHERE token_hash = ?");
const insertCustomerSession = database.prepare("INSERT INTO customer_sessions (token_hash, customer_id, expire) VALUES (?, ?, ?)");
const findCustomerByEmail = database.prepare("SELECT * FROM customers WHERE email = ?");
const findCustomerById = database.prepare("SELECT * FROM customers WHERE id = ?");
const insertCustomer = database.prepare("INSERT INTO customers (name, email, phone, password_hash, loyalty_points, referral_code, created_at) VALUES (?, ?, ?, ?, 0, ?, ?)");
const sharedCarts = new Map();

function customerFromRequest(request) {
  const cookieHeader = request.headers.cookie || "";
  const tokenPart = cookieHeader.split(";").map(part => part.trim()).find(part => part.startsWith(`${customerCookieName}=`));
  let token = "";
  try {
    token = tokenPart ? decodeURIComponent(tokenPart.slice(customerCookieName.length + 1)) : "";
  } catch {
    return null;
  }
  if (!token) return null;
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const sessionRow = customerSessionTable.get(tokenHash);
  if (!sessionRow || sessionRow.expire <= Date.now()) {
    if (sessionRow) deleteCustomerSession.run(tokenHash);
    return null;
  }
  return findCustomerById.get(sessionRow.customer_id) || null;
}

function requireCustomer(request, response, next) {
  const customer = customerFromRequest(request);
  if (!customer) return sendError(response, 401, "برای مشاهده این بخش وارد حساب شوید.");
  request.customer = customer;
  next();
}

function customerPayload(customer) {
  return {
    name: customer.name,
    email: customer.email,
    phone: decryptPrivateValue(customer.phone),
    loyaltyPoints: customer.loyalty_points,
    referralCode: customer.referral_code,
    createdAt: customer.created_at
  };
}

function createCustomerSession(customer, response) {
  const token = crypto.randomBytes(32).toString("base64url");
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  insertCustomerSession.run(tokenHash, customer.id, Date.now() + 30 * 24 * 60 * 60 * 1000);
  response.cookie(customerCookieName, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: secureCookies,
    maxAge: 30 * 24 * 60 * 60 * 1000,
    path: "/"
  });
}

app.get("/api/orders/:reference/status", (request, response) => {
  const reference = typeof request.params.reference === "string" ? request.params.reference.trim().toUpperCase() : "";
  if (!/^FC-[A-Z0-9]+-[A-Z0-9]+$/.test(reference)) return sendError(response, 404, "Order not found.");
  const order = getPublicOrderStatus.get(reference);
  if (!order) return sendError(response, 404, "Order not found.");
  response.set("Cache-Control", "no-store");
  response.json({ reference: order.reference, status: order.status, createdAt: order.created_at, updatedAt: order.updated_at });
});

app.post("/api/customer/register", customerRegistrationLimiter, async (request, response, next) => {
  const name = typeof request.body?.name === "string" ? request.body.name.trim() : "";
  const email = typeof request.body?.email === "string" ? request.body.email.trim().toLowerCase() : "";
  const phone = typeof request.body?.phone === "string" ? request.body.phone.trim() : "";
  const password = typeof request.body?.password === "string" ? request.body.password : "";
  if (name.length < 2 || name.length > 100 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || phone.length < 8 || phone.length > 24 || !/^[+()\d.\-\s]+$/.test(phone) || password.length < 8 || password.length > 200) {
    return sendError(response, 400, "اطلاعات عضویت کامل و معتبر نیست.");
  }
  if (findCustomerByEmail.get(email)) return sendError(response, 409, "این ایمیل قبلاً ثبت شده است.");
  try {
    const passwordHash = await bcrypt.hash(password, 12);
    const referralCode = `FC-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
    const result = database.transaction(() => insertCustomer.run(name, email, encryptPrivateValue(phone), passwordHash, referralCode, new Date().toISOString()))();
    const customer = findCustomerById.get(result.lastInsertRowid);
    createCustomerSession(customer, response);
    response.status(201).json({ customer: customerPayload(customer) });
  } catch (error) {
    if (error.code === "SQLITE_CONSTRAINT_UNIQUE") return sendError(response, 409, "این ایمیل قبلاً ثبت شده است.");
    next(error);
  }
});

app.post("/api/customer/login", customerLoginLimiter, async (request, response, next) => {
  const email = typeof request.body?.email === "string" ? request.body.email.trim().toLowerCase() : "";
  const password = typeof request.body?.password === "string" ? request.body.password : "";
  try {
    const customer = findCustomerByEmail.get(email);
    if (!customer || !(await bcrypt.compare(password, customer.password_hash))) return sendError(response, 401, "ایمیل یا رمز عبور اشتباه است.");
    createCustomerSession(customer, response);
    response.json({ customer: customerPayload(customer) });
  } catch (error) {
    next(error);
  }
});

app.post("/api/customer/logout", requireCustomer, (request, response) => {
  const cookieHeader = request.headers.cookie || "";
  const tokenPart = cookieHeader.split(";").map(part => part.trim()).find(part => part.startsWith(`${customerCookieName}=`));
  if (tokenPart) deleteCustomerSession.run(crypto.createHash("sha256").update(decodeURIComponent(tokenPart.slice(customerCookieName.length + 1))).digest("hex"));
  response.clearCookie(customerCookieName, { path:"/", httpOnly:true, sameSite:"lax", secure:secureCookies });
  response.status(204).end();
});

app.get("/api/customer/session", requireCustomer, (request, response) => {
  const customer = request.customer;
  response.set("Cache-Control","no-store");
  const addresses = database.prepare("SELECT id, label, address, is_default FROM customer_addresses WHERE customer_id = ? ORDER BY is_default DESC, id DESC").all(customer.id).map(row => ({...row,address:decryptPrivateValue(row.address)}));
  const orders = database.prepare("SELECT reference,status,created_at,updated_at,total_cents,delivery_mode,scheduled_at,items_json FROM orders WHERE customer_id = ? ORDER BY created_at DESC LIMIT 100").all(customer.id).map(order => {
    const { items_json: itemsJson, ...summary } = order;
    return { ...summary, items: JSON.parse(itemsJson) };
  });
  response.json({ customer: customerPayload(customer), addresses, orders });
});

app.get("/api/customer/tracking", requireCustomer, (request, response) => {
  response.set("Cache-Control", "no-store");
  const orders = database.prepare("SELECT id, reference, status, updated_at FROM orders WHERE customer_id = ? ORDER BY created_at DESC LIMIT 100").all(request.customer.id);
  const trips = orders.map(order => ({
    reference: order.reference,
    status: order.status,
    tracking: deliveryTrackingFor(order)
  })).filter(item => item.tracking);
  response.json({ trips });
});

app.put("/api/customer/addresses", requireCustomer, (request, response) => {
  const label = typeof request.body?.label === "string" ? request.body.label.trim() : "خانه";
  const address = typeof request.body?.address === "string" ? request.body.address.trim() : "";
  if (!label || label.length > 40 || address.length < 8 || address.length > 500) return sendError(response,400,"نام و نشانی معتبر وارد کنید.");
  const isDefault = Boolean(request.body?.isDefault);
  const saveAddress = database.transaction(() => {
    if (isDefault) database.prepare("UPDATE customer_addresses SET is_default = 0 WHERE customer_id = ?").run(request.customer.id);
    const result = database.prepare("INSERT INTO customer_addresses (customer_id,label,address,is_default) VALUES (?, ?, ?, ?)").run(request.customer.id,label,encryptPrivateValue(address),isDefault ? 1 : 0);
    return result.lastInsertRowid;
  });
  response.status(201).json({ id: saveAddress(), saved:true });
});

app.patch("/api/customer/profile", requireCustomer, (request, response) => {
  const name = typeof request.body?.name === "string" ? request.body.name.trim() : "";
  const phone = typeof request.body?.phone === "string" ? request.body.phone.trim() : "";
  if (name.length < 2 || name.length > 100 || phone.length < 8 || phone.length > 24 || !/^[+()\d.\-\s]+$/.test(phone)) {
    return sendError(response,400,"نام و شمارهٔ تماس معتبر وارد کنید.");
  }
  database.prepare("UPDATE customers SET name = ?, phone = ? WHERE id = ?").run(name,encryptPrivateValue(phone),request.customer.id);
  response.json({ customer: customerPayload(findCustomerById.get(request.customer.id)) });
});

app.patch("/api/customer/addresses/:id/default", requireCustomer, (request, response) => {
  const id = Number(request.params.id);
  const address = database.prepare("SELECT id FROM customer_addresses WHERE id = ? AND customer_id = ?").get(id,request.customer.id);
  if (!Number.isSafeInteger(id) || !address) return sendError(response,404,"نشانی پیدا نشد.");
  database.transaction(() => {
    database.prepare("UPDATE customer_addresses SET is_default = 0 WHERE customer_id = ?").run(request.customer.id);
    database.prepare("UPDATE customer_addresses SET is_default = 1 WHERE id = ? AND customer_id = ?").run(id,request.customer.id);
  })();
  response.json({ saved:true });
});

app.delete("/api/customer/addresses/:id", requireCustomer, (request, response) => {
  const id = Number(request.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return sendError(response,400,"نشانی معتبر نیست.");
  const result = database.prepare("DELETE FROM customer_addresses WHERE id = ? AND customer_id = ?").run(id,request.customer.id);
  if (!result.changes) return sendError(response,404,"نشانی پیدا نشد.");
  response.status(204).end();
});

app.post("/api/recommendations", (request, response) => {
  const cartIds = new Set(Array.isArray(request.body?.items) ? request.body.items.map(item => item.id) : []);
  const recommendations = Object.entries(menu)
    .filter(([id]) => !cartIds.has(id))
    .sort((a,b) => (b[1].category === "Burgers") - (a[1].category === "Burgers"))
    .slice(0,3)
    .map(([id,item]) => ({id,name:item.name,price:item.price / 100,category:item.category}));
  response.json({ recommendations });
});

app.get("/api/inventory", (request, response) => {
  const rows = database.prepare("SELECT item_id, quantity, available FROM inventory").all();
  response.set("Cache-Control","no-store");
  response.json({ inventory:Object.fromEntries(rows.map(row => [row.item_id,{quantity:row.quantity,available:Boolean(row.available)}])) });
});

app.put("/api/admin/inventory/:itemId", requireAdmin, requireCsrf, (request, response) => {
  const itemId = request.params.itemId;
  const quantity = Number.isInteger(request.body?.quantity) ? Math.max(0, request.body.quantity) : null;
  const available = typeof request.body?.available === "boolean" ? request.body.available : quantity !== 0;
  database.prepare(`INSERT INTO inventory (item_id,quantity,available,updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(item_id) DO UPDATE SET quantity=excluded.quantity, available=excluded.available, updated_at=excluded.updated_at`).run(itemId,quantity,available?1:0,new Date().toISOString());
  response.json({ itemId, quantity, available });
});

app.post("/api/cart/share", (request, response) => {
  if (!Array.isArray(request.body?.items) || request.body.items.length > 30) return sendError(response,400,"سبد معتبر نیست.");
  const code = crypto.randomBytes(5).toString("base64url");
  sharedCarts.set(code,{items:request.body.items,expires:Date.now()+24*60*60*1000});
  response.json({ code, url:`/cart/${code}` });
});
app.get("/api/cart/share/:code", (request, response) => {
  const entry = sharedCarts.get(request.params.code);
  if (!entry || entry.expires <= Date.now()) return sendError(response,404,"سبد اشتراک‌گذاری‌شده پیدا نشد.");
  response.json({ items:entry.items });
});

app.post("/api/orders", orderLimiter, (request, response) => {
  const body = request.body || {};
  const checkoutCustomer = body.customer || {};
  const name = typeof checkoutCustomer.name === "string" ? checkoutCustomer.name.trim() : "";
  const phone = typeof checkoutCustomer.phone === "string" ? checkoutCustomer.phone.trim() : "";
  const address = typeof checkoutCustomer.address === "string" ? checkoutCustomer.address.trim() : "";

  if (typeof body.website === "string" && body.website.trim()) return sendError(response, 400, "Unable to place this order.");
  if (name.length < 2 || name.length > 100) return sendError(response, 400, "Enter a valid name.");
  if (phone.length < 8 || phone.length > 24 || !/^[+()\d.\-\s]+$/.test(phone)) return sendError(response, 400, "Enter a valid phone number.");
  if (address.length < 8 || address.length > 500) return sendError(response, 400, "Enter a valid delivery address.");
  if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 30) return sendError(response, 400, "Your cart is empty or contains too many items.");

  let items;
  try {
    items = body.items.map(normalizeOrderItem);
  } catch (error) {
    return sendError(response, 400, error.message);
  }

  const subtotalCents = items.reduce((sum, item) => sum + item.unitPrice * item.qty, 0);
  if (subtotalCents > 500000) return sendError(response, 400, "The order total exceeds the allowed limit.");
  const requestedPromo = typeof body.promoCode === "string" ? body.promoCode.trim().toUpperCase() : "";
  let percentOff = 0;
  if (requestedPromo === "FLAME10") percentOff = 10;
  else if (requestedPromo) {
    const promo = database.prepare("SELECT percent_off FROM promos WHERE code = ? AND active = 1").get(requestedPromo);
    if (promo) percentOff = promo.percent_off;
  }
  const loggedCustomer = customerFromRequest(request);
  if (requestedPromo && !percentOff && !(loggedCustomer && requestedPromo === loggedCustomer.referral_code)) return sendError(response, 400, "Invalid promo code.");
  if (loggedCustomer && requestedPromo === loggedCustomer.referral_code) percentOff = 10;
  const promoCode = requestedPromo || null;
  const discountCents = percentOff ? Math.round(subtotalCents * percentOff / 100) : 0;
  const deliveryCents = subtotalCents >= 2500 ? 0 : 250;
  const totalCents = subtotalCents - discountCents + deliveryCents;
  const deliveryMode = body.deliveryMode === "scheduled" ? "scheduled" : "asap";
  const scheduledAt = deliveryMode === "scheduled" && typeof body.scheduledAt === "string" ? body.scheduledAt : null;
  if (scheduledAt) {
    const scheduledDate = new Date(scheduledAt);
    if (Number.isNaN(scheduledDate.getTime()) || scheduledDate.getTime() < Date.now() - 5 * 60 * 1000) return sendError(response,400,"زمان تحویل معتبر نیست.");
  }
  const now = new Date().toISOString();
  const reference = `FC-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;

  try {
    const saveOrder = database.transaction(() => {
      for (const item of body.items) {
        const stock = database.prepare("SELECT quantity, available FROM inventory WHERE item_id = ?").get(item.id);
        if (stock && (!stock.available || (stock.quantity !== null && stock.quantity < item.qty))) {
          const error = new Error("یکی از آیتم‌ها در این لحظه تمام‌شده است.");
          error.code = "OUT_OF_STOCK";
          throw error;
        }
      }
      insertOrder.run({
        reference,
        customer_name: encryptPrivateValue(name),
        customer_phone: encryptPrivateValue(phone),
        delivery_address: encryptPrivateValue(address),
        items_json: JSON.stringify(items),
        subtotal_cents: subtotalCents,
        discount_cents: discountCents,
        delivery_cents: deliveryCents,
        total_cents: totalCents,
        promo_code: promoCode,
        customer_id: loggedCustomer?.id || null,
        delivery_mode: deliveryMode,
        scheduled_at: scheduledAt,
        created_at: now,
        updated_at: now
      });
      for (const item of body.items) {
        const stock = database.prepare("SELECT quantity FROM inventory WHERE item_id = ?").get(item.id);
        if (stock && stock.quantity !== null) database.prepare("UPDATE inventory SET quantity = quantity - ?, updated_at = ? WHERE item_id = ?").run(item.qty, now, item.id);
      }
      if (loggedCustomer) {
        const earned = Math.max(1, Math.floor(totalCents / 100));
        database.prepare("UPDATE customers SET loyalty_points = loyalty_points + ? WHERE id = ?").run(earned, loggedCustomer.id);
        const addresses = database.prepare("SELECT id, address FROM customer_addresses WHERE customer_id = ?").all(loggedCustomer.id);
        const existingAddress = addresses.find(saved => decryptPrivateValue(saved.address) === address);
        database.prepare("UPDATE customer_addresses SET is_default = 0 WHERE customer_id = ?").run(loggedCustomer.id);
        if (existingAddress) {
          database.prepare("UPDATE customer_addresses SET is_default = 1 WHERE id = ?").run(existingAddress.id);
        } else {
          database.prepare("INSERT INTO customer_addresses (customer_id,label,address,is_default) VALUES (?, ?, ?, 1)")
            .run(loggedCustomer.id, "آخرین سفارش", encryptPrivateValue(address));
        }
      }
    });
    saveOrder();
    response.status(201).json({ reference, total: totalCents / 100 });
  } catch (error) {
    if (error.code === "OUT_OF_STOCK") return sendError(response,409,error.message);
    console.error("Unable to save order:", error);
    sendError(response, 500, "We could not save your order. Please try again.");
  }
});

app.post("/api/admin/login", adminLoginLimiter, async (request, response, next) => {
  const username = typeof request.body?.username === "string" ? request.body.username : "";
  const password = typeof request.body?.password === "string" ? request.body.password : "";
  const userMatches = crypto.timingSafeEqual(
    crypto.createHash("sha256").update(username).digest(),
    crypto.createHash("sha256").update(adminUsername).digest()
  );
  let passwordMatches = false;
  try {
    passwordMatches = await bcrypt.compare(password, adminPasswordHash);
  } catch (error) {
    return next(error);
  }
  if (!userMatches || !passwordMatches) return sendError(response, 401, "نام کاربری یا رمز عبور درست نیست.");

  request.session.regenerate(error => {
    if (error) return next(error);
    request.session.admin = true;
    request.session.csrfToken = crypto.randomBytes(32).toString("hex");
    request.session.save(saveError => {
      if (saveError) return next(saveError);
      response.json({ csrfToken: request.session.csrfToken });
    });
  });
});

app.get("/api/admin/session", requireAdmin, (request, response) => {
  response.set("Cache-Control", "no-store");
  response.json({ csrfToken: request.session.csrfToken });
});

app.post("/api/admin/logout", requireAdmin, requireCsrf, (request, response, next) => {
  request.session.destroy(error => {
    if (error) return next(error);
    response.clearCookie("flame_admin", {
      httpOnly: true,
      secure: secureCookies,
      sameSite: "strict"
    });
    response.status(204).end();
  });
});

app.get("/api/admin/orders", requireAdmin, (request, response) => {
  response.set("Cache-Control", "no-store");
  const orders = listOrders.all().map(order => {
    const { items_json: itemsJson, ...record } = order;
    return {
      ...record,
      customer_name: decryptPrivateValue(order.customer_name),
      customer_phone: decryptPrivateValue(order.customer_phone),
      delivery_address: decryptPrivateValue(order.delivery_address),
      items: JSON.parse(itemsJson),
      tracking: deliveryTrackingFor(order)
    };
  });
  response.json({ orders });
});

app.get("/api/admin/tracking", requireAdmin, (request, response) => {
  response.set("Cache-Control", "no-store");
  const trips = listOrders.all()
    .filter(order => order.status === "dispatched" || order.status === "delivered")
    .map(order => ({
      id: order.id,
      reference: order.reference,
      tracking: deliveryTrackingFor(order)
    }))
    .filter(item => item.tracking);
  response.json({ trips });
});

app.patch("/api/admin/orders/:id/status", requireAdmin, requireCsrf, (request, response) => {
  const id = Number(request.params.id);
  const status = request.body?.status;
  if (!Number.isSafeInteger(id) || id < 1 || !orderStatuses.has(status)) {
    return sendError(response, 400, "Invalid order or status.");
  }
  const order = getOrder.get(id);
  if (!order) return sendError(response, 404, "Order not found.");
  if (!allowedTransitions[order.status].has(status)) {
    return sendError(response, 409, "This order cannot move to that status.");
  }
  const updatedAt = new Date().toISOString();
  const updateOrder = database.transaction(() => {
    setOrderStatus.run(status, updatedAt, id);
    if (status === "dispatched") {
      const destination = deliveryStops[(id - 1) % deliveryStops.length];
      createDeliveryTrip.run(id, destination.id, updatedAt);
    }
  });
  updateOrder();
  const updatedOrder = getOrder.get(id);
  response.json({ id, status, tracking: deliveryTrackingFor(updatedOrder) });
});

app.use((error, request, response, next) => {
  if (response.headersSent) return next(error);
  console.error("Request failed:", error);
  response.status(500).json({ error: "An unexpected server error occurred." });
});

const server = app.listen(port, host, () => {
  console.log(`Flame & Craft order service listening on http://${host}:${port}`);
  console.log("Admin login page: /admin");
});

function shutdown() {
  const forceClose = setTimeout(() => server.closeAllConnections(), 5000);
  forceClose.unref();
  server.close(() => {
    clearTimeout(forceClose);
    sessionStore.close();
    database.close();
  });
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
