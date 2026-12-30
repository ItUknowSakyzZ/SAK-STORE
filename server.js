
const express = require("express");
const path = require("path");
const crypto = require("crypto");
const { promisify } = require("util");
const { Pool } = require("pg");

const app = express();
const scrypt = promisify(crypto.scrypt);

app.use(express.json({ limit: "1mb" }));

// Website files
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/admin", (req, res) => {
  res.sendFile(path.join(__dirname, "admin.html"));
});

app.use("/images", express.static(path.join(__dirname, "images")));

// Database
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

const API_KEY = process.env.BUYSELLROBUX_API_KEY;
const API_URL = "https://buysellrobux.com/api/v1/robux";

const DEFAULT_SETTINGS = {
  siteName: "SAK STORE",
  telegramLink: "https://t.me/ItUknowSakyzZ",
  heroText: "Robux Top Up",
  paymentQr: "/images/payment-qr.jpg",

  publicPackages: [
    { robux: 50, price: 0.45 },
    { robux: 100, price: 0.85 },
    { robux: 200, price: 1.70 },
    { robux: 300, price: 2.55 },
    { robux: 400, price: 3.40 },
    { robux: 500, price: 4.25 },
    { robux: 1000, price: 8.25 }
  ],

  resellerPrices: [
    { robux: 50, price: 0.37 },
    { robux: 100, price: 0.75 },
    { robux: 200, price: 1.50 },
    { robux: 300, price: 2.25 },
    { robux: 400, price: 3.00 },
    { robux: 500, price: 3.75 },
    { robux: 600, price: 4.50 },
    { robux: 700, price: 5.25 },
    { robux: 800, price: 6.00 },
    { robux: 900, price: 6.75 },
    { robux: 1000, price: 7.50 },
    { robux: 2000, price: 15.00 },
    { robux: 3000, price: 22.50 },
    { robux: 4000, price: 30.00 },
    { robux: 5000, price: 37.50 },
    { robux: 6000, price: 45.00 },
    { robux: 7000, price: 52.50 },
    { robux: 8000, price: 60.00 },
    { robux: 9000, price: 67.50 },
    { robux: 10000, price: 75.00 }
  ]
};

// Helpers
function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function makeToken() {
  return crypto.randomBytes(48).toString("hex");
}

function money(value) {
  return Number(Number(value).toFixed(2));
}

function validAmount(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 && n <= 100000;
}

function telegramText(text) {
  if (!process.env.TELEGRAM_BOT_TOKEN || !process.env.TELEGRAM_CHAT_ID) {
    return Promise.resolve();
  }

  return fetch(
    `https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: process.env.TELEGRAM_CHAT_ID,
        text
      })
    }
  ).catch(error => console.error("Telegram error:", error));
}

async function getSettings() {
  const result = await pool.query(
    "SELECT settings FROM site_settings WHERE id = 1"
  );
  return result.rows[0]?.settings || DEFAULT_SETTINGS;
}

async function transaction(callback) {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const result = await callback(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

// Admin authentication
function isAdmin(req) {
  const expected = process.env.ADMIN_PASSWORD || "";
  const supplied = req.headers["x-admin-password"] || "";

  if (!expected || !supplied) return false;

  const a = Buffer.from(expected);
  const b = Buffer.from(String(supplied));

  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function requireAdmin(req, res, next) {
  if (!isAdmin(req)) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  next();
}

// Customer authentication
async function requireUser(req, res, next) {
  try {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ")
      ? header.slice(7)
      : "";

    if (!token) {
      return res.status(401).json({ error: "សូមចូលគណនីជាមុនសិន" });
    }

    const result = await pool.query(
      `SELECT u.id, u.username
       FROM user_sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1
       AND s.expires_at > NOW()`,
      [hashToken(token)]
    );

    if (!result.rows.length) {
      return res.status(401).json({ error: "Session ផុតកំណត់ សូមចូលម្ដងទៀត" });
    }

    req.user = result.rows[0];
    next();
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Authentication error" });
  }
}

// Website settings
app.get("/api/settings", async (req, res) => {
  try {
    const settings = await getSettings();

    // Never send reseller prices to public customers.
    res.json({
      siteName: settings.siteName,
      telegramLink: settings.telegramLink,
      heroText: settings.heroText,
      paymentQr: settings.paymentQr || "/images/payment-qr.jpg",
      publicPackages: settings.publicPackages
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Cannot load settings" });
  }
});

// Stock
app.get("/api/stock", async (req, res) => {
  try {
    if (!API_KEY) {
      return res.status(500).json({ error: "API Key មិនទាន់កំណត់" });
    }

    const response = await fetch(API_URL, {
      headers: { Authorization: `Bearer ${API_KEY}` }
    });

    if (!response.ok) {
      return res.status(502).json({ error: "BuySellRobux API error" });
    }

    res.json(await response.json());
  } catch (error) {
    console.error(error);
    res.status(502).json({ error: "មិនអាចទាញ Stock បានទេ" });
  }
});

// Register customer
app.post("/api/auth/register", async (req, res) => {
  try {
    const username = String(req.body.username || "").trim();
    const password = String(req.body.password || "");

    if (!/^[a-zA-Z0-9_]{3,24}$/.test(username)) {
      return res.status(400).json({
        error: "Username ត្រូវមាន 3-24 តួអក្សរ ជាអក្សរ លេខ ឬ _"
      });
    }

    if (password.length < 8 || password.length > 128) {
      return res.status(400).json({
        error: "លេខសម្ងាត់ត្រូវមានយ៉ាងតិច 8 តួអក្សរ"
      });
    }

    const salt = crypto.randomBytes(16).toString("hex");
    const passwordHash = await scrypt(password, salt, 64);
    const token = makeToken();

    const user = await transaction(async client => {
      const result = await client.query(
        `INSERT INTO users
         (username, username_lower, password_hash, password_salt)
         VALUES ($1, $2, $3, $4)
         RETURNING id, username`,
        [
          username,
          username.toLowerCase(),
          passwordHash.toString("hex"),
          salt
        ]
      );

      const created = result.rows[0];

      await client.query(
        "INSERT INTO user_sessions (user_id, token_hash) VALUES ($1, $2)",
        [created.id, hashToken(token)]
      );

      return created;
    });

    res.json({
      ok: true,
      token,
      user
    });
  } catch (error) {
    if (error.code === "23505") {
      return res.status(409).json({ error: "Username នេះមានអ្នកប្រើរួចហើយ" });
    }

    console.error(error);
    res.status(500).json({ error: "មិនអាចបង្កើតគណនីបានទេ" });
  }
});

// Login customer
app.post("/api/auth/login", async (req, res) => {
  try {
    const username = String(req.body.username || "").trim();
    const password = String(req.body.password || "");

    const result = await pool.query(
      `SELECT id, username, password_hash, password_salt
       FROM users WHERE username_lower = $1`,
      [username.toLowerCase()]
    );

    if (!result.rows.length) {
      return res.status(401).json({ error: "Username ឬ Password មិនត្រឹមត្រូវទេ" });
    }

    const user = result.rows[0];
    const calculated = await scrypt(password, user.password_salt, 64);
    const saved = Buffer.from(user.password_hash, "hex");

    if (
      calculated.length !== saved.length ||
      !crypto.timingSafeEqual(calculated, saved)
    ) {
      return res.status(401).json({ error: "Username ឬ Password មិនត្រឹមត្រូវទេ" });
    }

    const token = makeToken();

    await pool.query(
      `INSERT INTO user_sessions (user_id, token_hash)
       VALUES ($1, $2)`,
      [user.id, hashToken(token)]
    );

    res.json({
      ok: true,
      token,
      user: { id: user.id, username: user.username }
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "មិនអាចចូលគណនីបានទេ" });
  }
});

// Logout
app.post("/api/auth/logout", requireUser, async (req, res) => {
  const token = req.headers.authorization.slice(7);

  await pool.query(
    "DELETE FROM user_sessions WHERE token_hash = $1",
    [hashToken(token)]
  );

  res.json({ ok: true });
});

// Customer wallet
app.get("/api/wallet", requireUser, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT username, balance
       FROM users WHERE id = $1`,
      [req.user.id]
    );

    res.json({
      username: result.rows[0].username,
      balance: money(result.rows[0].balance)
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Cannot load wallet" });
  }
});

// Create deposit or withdrawal request
app.post("/api/wallet/:type", requireUser, async (req, res) => {
  const type = req.params.type;

  if (!["deposit", "withdraw"].includes(type)) {
    return res.status(400).json({ error: "ប្រភេទសំណើមិនត្រឹមត្រូវ" });
  }

  const amount = money(req.body.amount);
  const note = String(req.body.note || "").trim().slice(0, 300);

  if (!validAmount(amount)) {
    return res.status(400).json({ error: "ចំនួនប្រាក់មិនត្រឹមត្រូវ" });
  }

  try {
    const request = await transaction(async client => {
      if (type === "withdraw") {
        const user = await client.query(
          "SELECT balance FROM users WHERE id = $1 FOR UPDATE",
          [req.user.id]
        );

        if (Number(user.rows[0].balance) < amount) {
          const error = new Error("សមតុល្យរបស់អ្នកមិនគ្រប់គ្រាន់ទេ");
          error.status = 400;
          throw error;
        }

        // Reserve the requested withdrawal amount immediately.
        await client.query(
          "UPDATE users SET balance = balance - $1 WHERE id = $2",
          [amount, req.user.id]
        );
      }

      const result = await client.query(
        `INSERT INTO wallet_requests
         (user_id, type, amount, note, status)
         VALUES ($1, $2, $3, $4, 'pending')
         RETURNING id`,
        [req.user.id, type, amount, note]
      );

      return result.rows[0];
    });

    await telegramText(
      `💰 SAK STORE - ${type === "deposit" ? "Deposit" : "Withdraw"} Request\n\n` +
      `👤 User: ${req.user.username}\n` +
      `💵 Amount: $${amount.toFixed(2)}\n` +
      `📝 Note: ${note || "None"}\n` +
      `🆔 Request: ${request.id}\n` +
      `⏳ Status: Pending approval`
    );

    res.json({
      ok: true,
      message: "បានផ្ញើសំណើទៅម្ចាស់ហាងហើយ។ សូមរង់ចាំការអនុម័ត។",
      requestId: request.id
    });
  } catch (error) {
    console.error(error);
    res.status(error.status || 500).json({
      error: error.message || "មិនអាចផ្ញើសំណើបានទេ"
    });
  }
});

// Customer wallet request history
app.get("/api/wallet/requests", requireUser, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, type, amount, note, status, created_at
       FROM wallet_requests
       WHERE user_id = $1
       ORDER BY created_at DESC`,
      [req.user.id]
    );

    res.json({ requests: result.rows });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Cannot load requests" });
  }
});

// Create order after customer says payment was made.
// Price is calculated from server settings, never from the browser.
app.post("/api/orders", requireUser, async (req, res) => {
  try {
    const username = String(req.body.username || "").trim();
    const robux = Number(req.body.robux);

    if (!/^[a-zA-Z0-9_]{3,40}$/.test(username)) {
      return res.status(400).json({ error: "Roblox Username មិនត្រឹមត្រូវ" });
    }

    if (!Number.isInteger(robux) || robux <= 0) {
      return res.status(400).json({ error: "ចំនួន Robux មិនត្រឹមត្រូវ" });
    }

    const settings = await getSettings();
    const product = (settings.publicPackages || []).find(
      item => Number(item.robux) === robux
    );

    if (!product) {
      return res.status(400).json({ error: "មិនមានកញ្ចប់ Robux នេះទេ" });
    }

    const amount = money(product.price);

    const order = await transaction(async client => {
      const inserted = await client.query(
        `INSERT INTO orders
         (user_id, username, robux, amount, status)
         VALUES ($1, $2, $3, $4, 'payment_submitted')
         RETURNING *`,
        [req.user.id, username, robux, amount]
      );

      const row = inserted.rows[0];
      const invoice = "K" + String(row.id).padStart(5, "0");

      const updated = await client.query(
        `UPDATE orders SET invoice_no = $1
         WHERE id = $2 RETURNING *`,
        [invoice, row.id]
      );

      return updated.rows[0];
    });

    await telegramText(
      `🛒 SAK STORE - New Order\n\n` +
      `🧾 Invoice: ${order.invoice_no}\n` +
      `👤 Customer: ${req.user.username}\n` +
      `🎮 Roblox: ${username}\n` +
      `💎 Robux: ${robux}\n` +
      `💵 Amount: $${amount.toFixed(2)}\n` +
      `📌 Status: Customer submitted payment - please verify manually.`
    );

    res.json({
      ok: true,
      order: {
        id: order.invoice_no,
        username: order.username,
        robux: Number(order.robux),
        amount: money(order.amount),
        status: order.status,
        created_at: order.created_at
      }
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "មិនអាចបង្កើត Order បានទេ" });
  }
});

// Customer sees only their own orders
app.get("/api/orders", requireUser, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT invoice_no AS id, username, robux, amount, status, created_at
       FROM orders
       WHERE user_id = $1
       ORDER BY created_at DESC`,
      [req.user.id]
    );

    res.json({ orders: result.rows });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Cannot load orders" });
  }
});

// Customer invoice detail - own order only
app.get("/api/orders/:invoice", requireUser, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT invoice_no AS id, username, robux, amount, status, created_at
       FROM orders
       WHERE invoice_no = $1 AND user_id = $2`,
      [req.params.invoice, req.user.id]
    );

    if (!result.rows.length) {
      return res.status(404).json({ error: "រកមិនឃើញ Order នេះទេ" });
    }

    res.json({ order: result.rows[0] });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Cannot load invoice" });
  }
});

// Owner: list all orders
app.get("/api/admin/orders", requireAdmin, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT o.*, u.username AS customer
       FROM orders o
       JOIN users u ON u.id = o.user_id
       ORDER BY o.created_at DESC
       LIMIT 500`
    );

    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Database error" });
  }
});

// Owner: change order status
app.patch("/api/admin/orders/:id", requireAdmin, async (req, res) => {
  const allowed = [
    "payment_submitted",
    "paid",
    "processing",
    "completed",
    "rejected"
  ];

  const status = req.body.status;

  if (!allowed.includes(status)) {
    return res.status(400).json({ error: "Invalid order status" });
  }

  try {
    const result = await pool.query(
      `UPDATE orders
       SET status = $1, updated_at = NOW()
       WHERE id = $2
       RETURNING *`,
      [status, req.params.id]
    );

    if (!result.rows.length) {
      return res.status(404).json({ error: "Order not found" });
    }

    const order = result.rows[0];

    await telegramText(
      `📦 SAK STORE - Order Update\n` +
      `Invoice: ${order.invoice_no}\n` +
      `Roblox: ${order.username}\n` +
      `Robux: ${order.robux}\n` +
      `Status: ${status}`
    );

    res.json({ ok: true, order });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Cannot update order" });
  }
});

// Owner: wallet requests
app.get("/api/admin/wallet-requests", requireAdmin, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT r.*, u.username
       FROM wallet_requests r
       JOIN users u ON u.id = r.user_id
       ORDER BY r.created_at DESC
       LIMIT 500`
    );

    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Database error" });
  }
});

// Owner: approve or reject wallet request
app.patch("/api/admin/wallet-requests/:id", requireAdmin, async (req, res) => {
  const status = req.body.status;

  if (!["approved", "rejected"].includes(status)) {
    return res.status(400).json({ error: "Invalid status" });
  }

  try {
    const request = await transaction(async client => {
      const found = await client.query(
        `SELECT * FROM wallet_requests
         WHERE id = $1 FOR UPDATE`,
        [req.params.id]
      );

      if (!found.rows.length) {
        const error = new Error("រកមិនឃើញសំណើនេះទេ");
        error.status = 404;
        throw error;
      }

      const row = found.rows[0];

      if (row.status !== "pending") {
        const error = new Error("សំណើនេះត្រូវបានដោះស្រាយរួចហើយ");
        error.status = 409;
        throw error;
      }

      if (row.type === "deposit" && status === "approved") {
        await client.query(
          "UPDATE users SET balance = balance + $1 WHERE id = $2",
          [row.amount, row.user_id]
        );
      }

      // Withdrawals were reserved when requested.
      // If rejected, return the reserved money.
      if (row.type === "withdraw" && status === "rejected") {
        await client.query(
          "UPDATE users SET balance = balance + $1 WHERE id = $2",
          [row.amount, row.user_id]
        );
      }

      const updated = await client.query(
        `UPDATE wallet_requests
         SET status = $1, reviewed_at = NOW()
         WHERE id = $2
         RETURNING *`,
        [status, row.id]
      );

      return updated.rows[0];
    });

    res.json({ ok: true, request });
  } catch (error) {
    console.error(error);
    res.status(error.status || 500).json({
      error: error.message || "Cannot update request"
    });
  }
});

// Reseller application
app.post("/api/reseller/apply", async (req, res) => {
  try {
    const name = String(req.body.name || "").trim();
    const telegram = String(req.body.telegram || "").trim();
    const contact = String(req.body.contact || "").trim();

    if (!name || !telegram) {
      return res.status(400).json({
        error: "សូមបំពេញឈ្មោះ និង Telegram"
      });
    }

    const result = await pool.query(
      `INSERT INTO reseller_applications
       (name, telegram, contact)
       VALUES ($1, $2, $3)
       RETURNING id`,
      [name, telegram, contact]
    );

    await telegramText(
      `📩 SAK STORE - Reseller Application\n\n` +
      `👤 Name: ${name}\n` +
      `📱 Telegram: ${telegram}\n` +
      `☎️ Contact: ${contact || "មិនបានបញ្ចូល"}\n` +
      `🆔 ID: ${result.rows[0].id}\n` +
      `⏳ Status: Pending`
    );

    res.json({
      ok: true,
      message: "បានផ្ញើពាក្យស្នើសុំរួចរាល់!"
    });
  } catch (error) {
    if (error.code === "23505") {
      return res.status(409).json({
        error: "Telegram នេះបានចុះឈ្មោះរួចហើយ"
      });
    }

    console.error(error);
    res.status(500).json({ error: "មានបញ្ហាក្នុងការចុះឈ្មោះ" });
  }
});

// Owner: get reseller applications
app.get("/api/admin/resellers", requireAdmin, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT * FROM reseller_applications
       ORDER BY created_at DESC`
    );
    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Database error" });
  }
});

// Owner: approve or reject reseller
app.patch("/api/admin/resellers/:id", requireAdmin, async (req, res) => {
  const status = req.body.status;

  if (!["approved", "rejected"].includes(status)) {
    return res.status(400).json({ error: "Invalid status" });
  }

  try {
    const result = await pool.query(
      `UPDATE reseller_applications
       SET status = $1
       WHERE id = $2
       RETURNING *`,
      [status, req.params.id]
    );

    if (!result.rows.length) {
      return res.status(404).json({ error: "Not found" });
    }

    res.json({ ok: true, reseller: result.rows[0] });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Database error" });
  }
});

// Owner: get settings
app.get("/api/admin/settings", requireAdmin, async (req, res) => {
  try {
    res.json(await getSettings());
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Cannot load settings" });
  }
});

// Owner: update settings
app.patch("/api/admin/settings", requireAdmin, async (req, res) => {
  try {
    const allowed = [
      "siteName",
      "telegramLink",
      "heroText",
      "paymentQr",
      "publicPackages",
      "resellerPrices"
    ];

    const settings = await getSettings();

    for (const key of allowed) {
      if (req.body[key] !== undefined) {
        settings[key] = req.body[key];
      }
    }

    for (const key of ["publicPackages", "resellerPrices"]) {
      if (!Array.isArray(settings[key])) {
        return res.status(400).json({ error: "Invalid price list" });
      }

      for (const item of settings[key]) {
        if (
          !Number.isInteger(Number(item.robux)) ||
          Number(item.robux) <= 0 ||
          !Number.isFinite(Number(item.price)) ||
          Number(item.price) <= 0
        ) {
          return res.status(400).json({ error: "Invalid price" });
        }
      }
    }

    if (
      typeof settings.siteName !== "string" ||
      typeof settings.telegramLink !== "string" ||
      typeof settings.heroText !== "string" ||
      typeof settings.paymentQr !== "string"
    ) {
      return res.status(400).json({ error: "Invalid settings" });
    }

    await pool.query(
      `UPDATE site_settings
       SET settings = $1::jsonb
       WHERE id = 1`,
      [JSON.stringify(settings)]
    );

    res.json({
      ok: true,
      message: "រក្សាទុកការកំណត់បានជោគជ័យ!",
      settings
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Cannot save settings" });
  }
});

// Start and create database tables
async function start() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS site_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      settings JSONB NOT NULL
    )
  `);

  await pool.query(`
    INSERT INTO site_settings (id, settings)
    VALUES (1, $1::jsonb)
    ON CONFLICT (id) DO NOTHING
  `, [JSON.stringify(DEFAULT_SETTINGS)]);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS reseller_applications (
      id BIGSERIAL PRIMARY KEY,
      name VARCHAR(80) NOT NULL,
      telegram VARCHAR(32) UNIQUE NOT NULL,
      contact VARCHAR(100),
      status VARCHAR(20) DEFAULT 'pending',
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id BIGSERIAL PRIMARY KEY,
      username VARCHAR(24) NOT NULL,
      username_lower VARCHAR(24) UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      balance NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (balance >= 0),
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_sessions (
      id BIGSERIAL PRIMARY KEY,
      user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT UNIQUE NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      expires_at TIMESTAMPTZ DEFAULT NOW() + INTERVAL '30 days'
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS orders (
      id BIGSERIAL PRIMARY KEY,
      invoice_no VARCHAR(40) UNIQUE,
      user_id BIGINT NOT NULL REFERENCES users(id),
      username VARCHAR(40) NOT NULL,
      robux INTEGER NOT NULL,
      amount NUMERIC(12,2) NOT NULL,
      status VARCHAR(30) NOT NULL DEFAULT 'payment_submitted',
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS wallet_requests (
      id BIGSERIAL PRIMARY KEY,
      user_id BIGINT NOT NULL REFERENCES users(id),
      type VARCHAR(20) NOT NULL CHECK (type IN ('deposit','withdraw')),
      amount NUMERIC(12,2) NOT NULL,
      note TEXT,
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      created_at TIMESTAMPTZ DEFAULT NOW(),
      reviewed_at TIMESTAMPTZ
    )
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS orders_user_idx
    ON orders(user_id, created_at DESC)
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS wallet_requests_user_idx
    ON wallet_requests(user_id, created_at DESC)
  `);

  // Add invoice numbers to orders created before this version, if any.
  await pool.query(`
    UPDATE orders
    SET invoice_no = 'K' || LPAD(id::text, 5, '0')
    WHERE invoice_no IS NULL
  `);

  const PORT = process.env.PORT || 3000;

  app.listen(PORT, () => {
    console.log("SAK STORE is running on port " + PORT);
  });
}

start().catch(error => {
  console.error("Startup error:", error);
  process.exit(1);
});
