const express = require("express");
const path = require("path");
const crypto = require("crypto");
const fs = require("fs");
const { promisify } = require("util");
const { Pool } = require("pg");

const app = express();
const scrypt = promisify(crypto.scrypt);

app.use(express.json({ limit: "8mb" }));
app.use("/images", express.static(path.join(__dirname, "images")));

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL ? { rejectUnauthorized: false } : undefined
});

const API_KEY = process.env.BUYSELLROBUX_API_KEY;
const API_URL = "https://buysellrobux.com/api/v1/robux";

const DEFAULT_SETTINGS = {
  siteName: "SAK STORE",
  telegramLink: "https://t.me/ItUknowSakyzZ",
  heroText: "សូមស្វាគមន៍មកកាន់ SAK STORE",
  paymentQr: "/images/payment-qr.jpg",
  logo: "",
  background: "",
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
    { robux: 2000, price: 15 },
    { robux: 3000, price: 22.50 },
    { robux: 4000, price: 30 },
    { robux: 5000, price: 37.50 },
    { robux: 6000, price: 45 },
    { robux: 7000, price: 52.50 },
    { robux: 8000, price: 60 },
    { robux: 9000, price: 67.50 },
    { robux: 10000, price: 75 }
  ]
};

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

async function telegramText(message) {
  if (!process.env.TELEGRAM_BOT_TOKEN || !process.env.TELEGRAM_CHAT_ID) return;
  try {
    await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: process.env.TELEGRAM_CHAT_ID, text: message })
    });
  } catch (e) {
    console.error("Telegram error:", e);
  }
}

async function getSettings() {
  const r = await pool.query("SELECT settings FROM site_settings WHERE id=1");
  return { ...DEFAULT_SETTINGS, ...(r.rows[0]?.settings || {}) };
}

async function transaction(callback) {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const result = await callback(c);
    await c.query("COMMIT");
    return result;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}

function requireAdmin(req, res, next) {
  const expected = process.env.ADMIN_PASSWORD || "";
  const supplied = String(req.headers["x-admin-password"] || "");
  if (!expected || !supplied) {
    return res.status(401).json({ error: "សូមបញ្ចូល Admin Password" });
  }
  const a = Buffer.from(expected);
  const b = Buffer.from(supplied);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({ error: "Admin Password មិនត្រឹមត្រូវទេ" });
  }
  next();
}

async function requireUser(req, res, next) {
  try {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!token) {
      return res.status(401).json({ error: "សូមចូលគណនីជាមុនសិន" });
    }

    const r = await pool.query(
      `SELECT u.id,u.username,u.is_reseller
       FROM user_sessions s
       JOIN users u ON u.id=s.user_id
       WHERE s.token_hash=$1 AND s.expires_at>NOW()`,
      [hashToken(token)]
    );

    if (!r.rows.length) {
      return res.status(401).json({ error: "Session ផុតកំណត់ សូមចូលម្ដងទៀត" });
    }
    req.user = r.rows[0];
    next();
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Authentication error" });
  }
}

// Website
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

// Public settings - never expose reseller prices
app.get("/api/settings", async (req, res) => {
  try {
    const s = await getSettings();
    res.json({
      siteName: s.siteName,
      telegramLink: s.telegramLink,
      heroText: s.heroText,
      paymentQr: s.paymentQr || "/images/payment-qr.jpg",
      logo: s.logo || "",
      background: s.background || "",
      publicPackages: s.publicPackages || []
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Cannot load settings" });
  }
});

// Reseller status - requires login
app.get("/api/reseller/status", requireUser, async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT id,status FROM reseller_applications
       WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1`,
      [req.user.id]
    );
    res.json({
      isReseller: req.user.is_reseller === true,
      application: r.rows[0] || null
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Cannot load reseller status" });
  }
});

// Private reseller prices - approved account only
app.get("/api/reseller/prices", requireUser, async (req, res) => {
  try {
    if (req.user.is_reseller !== true) {
      return res.status(403).json({ error: "គណនីរបស់អ្នកមិនទាន់ត្រូវបានអនុម័តជា RESELLER ទេ" });
    }
    const s = await getSettings();
    res.json({ prices: s.resellerPrices || [] });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Cannot load reseller prices" });
  }
});

// Robux stock
app.get("/api/stock", async (req, res) => {
  try {
    if (!API_KEY) return res.status(500).json({ error: "API Key មិនទាន់កំណត់" });
    const r = await fetch(API_URL, { headers: { Authorization: `Bearer ${API_KEY}` } });
    if (!r.ok) return res.status(502).json({ error: "BuySellRobux API error" });
    res.json(await r.json());
  } catch (e) {
    console.error(e);
    res.status(502).json({ error: "មិនអាចទាញ Stock បានទេ" });
  }
});

// Register
app.post("/api/auth/register", async (req, res) => {
  try {
    const username = String(req.body.username || "").trim();
    const password = String(req.body.password || "");
    if (!/^[a-zA-Z0-9_]{3,24}$/.test(username)) {
      return res.status(400).json({ error: "Username ត្រូវមាន 3-24 តួអក្សរ" });
    }
    if (password.length < 8 || password.length > 128) {
      return res.status(400).json({ error: "លេខសម្ងាត់ត្រូវមានយ៉ាងតិច 8 តួអក្សរ" });
    }

    const salt = crypto.randomBytes(16).toString("hex");
    const passwordHash = await scrypt(password, salt, 64);
    const token = makeToken();

    const user = await transaction(async c => {
      const r = await c.query(
        `INSERT INTO users(username,username_lower,password_hash,password_salt)
         VALUES($1,$2,$3,$4) RETURNING id,username,is_reseller`,
        [username, username.toLowerCase(), passwordHash.toString("hex"), salt]
      );
      const created = r.rows[0];
      await c.query(
        "INSERT INTO user_sessions(user_id,token_hash) VALUES($1,$2)",
        [created.id, hashToken(token)]
      );
      return created;
    });

    res.json({ ok: true, token, user });
  } catch (e) {
    if (e.code === "23505") return res.status(409).json({ error: "Username នេះមានអ្នកប្រើរួចហើយ" });
    console.error(e);
    res.status(500).json({ error: "មិនអាចបង្កើតគណនីបានទេ" });
  }
});

// Login
app.post("/api/auth/login", async (req, res) => {
  try {
    const username = String(req.body.username || "").trim().toLowerCase();
    const password = String(req.body.password || "");
    const r = await pool.query(
      `SELECT id,username,password_hash,password_salt,is_reseller
       FROM users WHERE username_lower=$1`,
      [username]
    );

    if (!r.rows.length) {
      return res.status(401).json({ error: "Username ឬ Password មិនត្រឹមត្រូវទេ" });
    }

    const u = r.rows[0];
    const calculated = await scrypt(password, u.password_salt, 64);
    const saved = Buffer.from(u.password_hash, "hex");
    if (calculated.length !== saved.length || !crypto.timingSafeEqual(calculated, saved)) {
      return res.status(401).json({ error: "Username ឬ Password មិនត្រឹមត្រូវទេ" });
    }

    const token = makeToken();
    await pool.query(
      "INSERT INTO user_sessions(user_id,token_hash) VALUES($1,$2)",
      [u.id, hashToken(token)]
    );

    res.json({
      ok: true,
      token,
      user: { id: u.id, username: u.username, is_reseller: u.is_reseller }
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "មិនអាចចូលគណនីបានទេ" });
  }
});

// Logout
app.post("/api/auth/logout", requireUser, async (req, res) => {
  const token = req.headers.authorization.slice(7);
  await pool.query("DELETE FROM user_sessions WHERE token_hash=$1", [hashToken(token)]);
  res.json({ ok: true });
});

// Wallet
app.get("/api/wallet", requireUser, async (req, res) => {
  try {
    const r = await pool.query("SELECT username,balance FROM users WHERE id=$1", [req.user.id]);
    res.json({ username: r.rows[0].username, balance: money(r.rows[0].balance) });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Cannot load wallet" });
  }
});

// Deposit and withdrawal
app.post("/api/wallet/:type", requireUser, async (req, res) => {
  const type = req.params.type;
  if (!["deposit", "withdraw"].includes(type)) {
    return res.status(400).json({ error: "ប្រភេទសំណើមិនត្រឹមត្រូវ" });
  }

  const amount = money(req.body.amount);
  const note = String(req.body.note || "").trim().slice(0, 300);
  if (!validAmount(amount)) return res.status(400).json({ error: "ចំនួនប្រាក់មិនត្រឹមត្រូវ" });
  if (type === "deposit" && !note) {
    return res.status(400).json({ error: "សូមបញ្ចូលលេខប្រតិបត្តិការ" });
  }

  try {
    const request = await transaction(async c => {
      if (type === "withdraw") {
        const u = await c.query("SELECT balance FROM users WHERE id=$1 FOR UPDATE", [req.user.id]);
        if (!u.rows.length || Number(u.rows[0].balance) < amount) {
          const e = new Error("សមតុល្យរបស់អ្នកមិនគ្រប់គ្រាន់ទេ");
          e.status = 400;
          throw e;
        }
        await c.query("UPDATE users SET balance=balance-$1 WHERE id=$2", [amount, req.user.id]);
      }

      const r = await c.query(
        `INSERT INTO wallet_requests(user_id,type,amount,note,status)
         VALUES($1,$2,$3,$4,'pending') RETURNING id`,
        [req.user.id, type, amount, note]
      );
      return r.rows[0];
    });

    await telegramText(
      `💰 SAK STORE - ${type.toUpperCase()}\nUser: ${req.user.username}\nAmount: $${amount.toFixed(2)}\nNote: ${note}\nRequest: ${request.id}`
    );
    res.json({ ok: true, requestId: request.id, message: "បានផ្ញើសំណើទៅម្ចាស់ហាងហើយ" });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message || "Cannot create request" });
  }
});

app.get("/api/wallet/requests", requireUser, async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT id,type,amount,note,status,created_at
       FROM wallet_requests WHERE user_id=$1 ORDER BY created_at DESC`,
      [req.user.id]
    );
    res.json({ requests: r.rows });
  } catch (e) {
    res.status(500).json({ error: "Cannot load requests" });
  }
});

// Create order - server selects the correct price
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

    const s = await getSettings();
    const reseller = req.user.is_reseller === true;
    const list = reseller ? (s.resellerPrices || []) : (s.publicPackages || []);
    const product = list.find(x => Number(x.robux) === robux);
    if (!product) {
      return res.status(400).json({ error: "មិនមានកញ្ចប់ Robux នេះទេ" });
    }

    const amount = money(product.price);
    const order = await transaction(async c => {
      const r = await c.query(
        `INSERT INTO orders(user_id,username,robux,amount,status,price_type)
         VALUES($1,$2,$3,$4,'payment_submitted',$5) RETURNING *`,
        [req.user.id, username, robux, amount, reseller ? "reseller" : "public"]
      );
      const row = r.rows[0];
      const invoice = "K" + String(row.id).padStart(5, "0");
      const u = await c.query(
        "UPDATE orders SET invoice_no=$1 WHERE id=$2 RETURNING *",
        [invoice, row.id]
      );
      return u.rows[0];
    });

    await telegramText(
      `🛒 NEW ORDER\nInvoice: ${order.invoice_no}\nCustomer: ${req.user.username}\nRoblox: ${username}\nRobux: ${robux}\nPrice type: ${reseller ? "RESELLER" : "PUBLIC"}\nAmount: $${amount.toFixed(2)}\nCustomer says payment sent. Verify manually.`
    );

    res.json({
      ok: true,
      order: {
        id: order.invoice_no,
        username: order.username,
        robux: Number(order.robux),
        amount: money(order.amount),
        status: order.status,
        price_type: order.price_type,
        created_at: order.created_at
      }
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "មិនអាចបង្កើត Order បានទេ" });
  }
});

app.get("/api/orders", requireUser, async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT invoice_no AS id,username,robux,amount,status,price_type,created_at
       FROM orders WHERE user_id=$1 ORDER BY created_at DESC`,
      [req.user.id]
    );
    res.json({ orders: r.rows });
  } catch (e) {
    res.status(500).json({ error: "Cannot load orders" });
  }
});

app.get("/api/orders/:invoice", requireUser, async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT invoice_no AS id,username,robux,amount,status,price_type,created_at
       FROM orders WHERE invoice_no=$1 AND user_id=$2`,
      [req.params.invoice, req.user.id]
    );
    if (!r.rows.length) return res.status(404).json({ error: "រកមិនឃើញ Order" });
    res.json({ order: r.rows[0] });
  } catch (e) {
    res.status(500).json({ error: "Cannot load invoice" });
  }
});

// OWNER statistics
app.get("/api/admin/stats", requireAdmin, async (req, res) => {
  try {
    const [users, orders, sales, pending, resellers] = await Promise.all([
      pool.query("SELECT COUNT(*) FROM users"),
      pool.query("SELECT COUNT(*) FROM orders"),
      pool.query("SELECT COALESCE(SUM(amount),0) AS total FROM orders WHERE status='completed'"),
      pool.query("SELECT COUNT(*) FROM orders WHERE status='payment_submitted'"),
      pool.query("SELECT COUNT(*) FROM reseller_applications")
    ]);
    res.json({
      users: Number(users.rows[0].count),
      orders: Number(orders.rows[0].count),
      completedSales: money(sales.rows[0].total),
      pendingOrders: Number(pending.rows[0].count),
      resellers: Number(resellers.rows[0].count)
    });
  } catch (e) {
    res.status(500).json({ error: "Cannot load statistics" });
  }
});

app.get("/api/admin/users", requireAdmin, async (req, res) => {
  try {
    const r = await pool.query(
      "SELECT id,username,balance,created_at,is_reseller FROM users ORDER BY created_at DESC LIMIT 500"
    );
    res.json(r.rows);
  } catch (e) {
    res.status(500).json({ error: "Cannot load users" });
  }
});

app.patch("/api/admin/users/:id/balance", requireAdmin, async (req, res) => {
  const amount = Number(req.body.amount);
  const action = req.body.action;
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100000 ||
      !["add", "subtract"].includes(action)) {
    return res.status(400).json({ error: "ចំនួនប្រាក់មិនត្រឹមត្រូវ" });
  }

  try {
    const r = await transaction(async c => {
      const u = await c.query("SELECT id,balance FROM users WHERE id=$1 FOR UPDATE", [req.params.id]);
      if (!u.rows.length) {
        const e = new Error("រកមិនឃើញគណនី");
        e.status = 404;
        throw e;
      }
      const oldBalance = Number(u.rows[0].balance);
      const newBalance = action === "add" ? oldBalance + amount : oldBalance - amount;
      if (newBalance < 0) {
        const e = new Error("សមតុល្យមិនគ្រប់គ្រាន់");
        e.status = 400;
        throw e;
      }
      const updated = await c.query(
        "UPDATE users SET balance=$1 WHERE id=$2 RETURNING id,username,balance",
        [money(newBalance), req.params.id]
      );
      return updated.rows[0];
    });

    await telegramText(
      `👑 OWNER BALANCE UPDATE\nUser: ${r.username}\nAction: ${action}\nAmount: $${amount.toFixed(2)}\nBalance: $${Number(r.balance).toFixed(2)}`
    );
    res.json({ ok: true, user: r });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message || "Cannot update balance" });
  }
});

app.get("/api/admin/wallet-requests", requireAdmin, async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT r.id,r.user_id,r.type,r.amount,r.note,r.status,r.created_at,u.username
       FROM wallet_requests r JOIN users u ON u.id=r.user_id
       ORDER BY r.created_at DESC LIMIT 500`
    );
    res.json(r.rows);
  } catch (e) {
    res.status(500).json({ error: "Database error" });
  }
});

app.patch("/api/admin/wallet-requests/:id", requireAdmin, async (req, res) => {
  const status = req.body.status;
  if (!["approved", "rejected"].includes(status)) {
    return res.status(400).json({ error: "Invalid status" });
  }
  try {
    const request = await transaction(async c => {
      const r = await c.query("SELECT * FROM wallet_requests WHERE id=$1 FOR UPDATE", [req.params.id]);
      if (!r.rows.length) {
        const e = new Error("រកមិនឃើញសំណើ");
        e.status = 404;
        throw e;
      }
      const row = r.rows[0];
      if (row.status !== "pending") {
        const e = new Error("សំណើនេះត្រូវបានដោះស្រាយរួចហើយ");
        e.status = 409;
        throw e;
      }
      if (row.type === "deposit" && status === "approved") {
        await c.query("UPDATE users SET balance=balance+$1 WHERE id=$2", [row.amount, row.user_id]);
      }
      if (row.type === "withdraw" && status === "rejected") {
        await c.query("UPDATE users SET balance=balance+$1 WHERE id=$2", [row.amount, row.user_id]);
      }
      const updated = await c.query(
        "UPDATE wallet_requests SET status=$1,reviewed_at=NOW() WHERE id=$2 RETURNING *",
        [status, row.id]
      );
      return updated.rows[0];
    });
    res.json({ ok: true, request });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message || "Cannot update request" });
  }
});

app.get("/api/admin/orders", requireAdmin, async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT o.*,u.username AS customer FROM orders o
       JOIN users u ON u.id=o.user_id
       ORDER BY o.created_at DESC LIMIT 500`
    );
    res.json(r.rows);
  } catch (e) {
    res.status(500).json({ error: "Database error" });
  }
});

app.patch("/api/admin/orders/:id", requireAdmin, async (req, res) => {
  const allowed = ["payment_submitted", "paid", "processing", "completed", "rejected"];
  const status = req.body.status;
  if (!allowed.includes(status)) return res.status(400).json({ error: "Invalid status" });

  try {
    const r = await pool.query(
      "UPDATE orders SET status=$1,updated_at=NOW() WHERE id=$2 RETURNING *",
      [status, req.params.id]
    );
    if (!r.rows.length) return res.status(404).json({ error: "Order not found" });
    await telegramText(`📦 ORDER UPDATE\nInvoice: ${r.rows[0].invoice_no}\nStatus: ${status}`);
    res.json({ ok: true, order: r.rows[0] });
  } catch (e) {
    res.status(500).json({ error: "Cannot update order" });
  }
});

// Reseller application - user must be logged in
app.post("/api/reseller/apply", requireUser, async (req, res) => {
  try {
    const name = String(req.body.name || "").trim();
    const telegram = String(req.body.telegram || "").trim();
    const contact = String(req.body.contact || "").trim();

    if (!name || !telegram) {
      return res.status(400).json({ error: "សូមបំពេញឈ្មោះ និង Telegram" });
    }

    const result = await transaction(async c => {
      const old = await c.query(
        `SELECT * FROM reseller_applications
         WHERE user_id=$1 OR LOWER(telegram)=LOWER($2)
         ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
        [req.user.id, telegram]
      );

      if (old.rows.length) {
        const row = old.rows[0];
        if (row.user_id && String(row.user_id) !== String(req.user.id)) {
          const e = new Error("Telegram នេះបានប្រើដោយគណនីផ្សេងរួចហើយ");
          e.status = 409;
          throw e;
        }
        if (row.status === "approved") {
          const e = new Error("គណនីរបស់អ្នកត្រូវបានអនុម័តជា RESELLER រួចហើយ");
          e.status = 409;
          throw e;
        }
        const updated = await c.query(
          `UPDATE reseller_applications
           SET user_id=$1,name=$2,telegram=$3,contact=$4,status='pending'
           WHERE id=$5 RETURNING id`,
          [req.user.id, name, telegram, contact, row.id]
        );
        return updated.rows[0];
      }

      const inserted = await c.query(
        `INSERT INTO reseller_applications(user_id,name,telegram,contact,status)
         VALUES($1,$2,$3,$4,'pending') RETURNING id`,
        [req.user.id, name, telegram, contact]
      );
      return inserted.rows[0];
    });

    await telegramText(
      `📩 RESELLER APPLICATION\nAccount: ${req.user.username}\nName: ${name}\nTelegram: ${telegram}\nContact: ${contact}\nID: ${result.id}`
    );
    res.json({ ok: true, message: "បានផ្ញើពាក្យសុំរួចរាល់!" });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message || "មានបញ្ហាក្នុងការចុះឈ្មោះ" });
  }
});

// OWNER: reseller applications
app.get("/api/admin/resellers", requireAdmin, async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT a.*,u.username AS account_username
       FROM reseller_applications a
       LEFT JOIN users u ON u.id=a.user_id
       ORDER BY a.created_at DESC`
    );
    res.json(r.rows);
  } catch (e) {
    res.status(500).json({ error: "Database error" });
  }
});

// OWNER: approve/reject reseller and update linked account
app.patch("/api/admin/resellers/:id", requireAdmin, async (req, res) => {
  const status = req.body.status;
  if (!["approved", "rejected"].includes(status)) {
    return res.status(400).json({ error: "Invalid status" });
  }

  try {
    const reseller = await transaction(async c => {
      const found = await c.query(
        "SELECT * FROM reseller_applications WHERE id=$1 FOR UPDATE",
        [req.params.id]
      );
      if (!found.rows.length) {
        const e = new Error("រកមិនឃើញពាក្យសុំ");
        e.status = 404;
        throw e;
      }
      const row = found.rows[0];

      // Old applications without linked accounts must apply again while logged in.
      if (!row.user_id) {
        const e = new Error("ពាក្យសុំនេះមកពីប្រព័ន្ធចាស់។ សូមឱ្យអ្នកដាក់ពាក្យចូលគណនី ហើយដាក់ពាក្យសុំ RESELLER ម្ដងទៀត។");
        e.status = 400;
        throw e;
      }

      await c.query(
        "UPDATE users SET is_reseller=$1 WHERE id=$2",
        [status === "approved", row.user_id]
      );
      const updated = await c.query(
        "UPDATE reseller_applications SET status=$1 WHERE id=$2 RETURNING *",
        [status, row.id]
      );
      return updated.rows[0];
    });

    await telegramText(
      `🤝 RESELLER ${status.toUpperCase()}\nAccount: ${reseller.user_id}\nName: ${reseller.name}`
    );
    res.json({ ok: true, reseller });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message || "Database error" });
  }
});

// OWNER settings
app.get("/api/admin/settings", requireAdmin, async (req, res) => {
  try {
    res.json(await getSettings());
  } catch (e) {
    res.status(500).json({ error: "Cannot load settings" });
  }
});

function saveImage(data, filename) {
  if (!data) return null;
  const match = String(data).match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!match) throw new Error("រូបភាពត្រូវជា PNG, JPG ឬ WEBP");
  const buffer = Buffer.from(match[2], "base64");
  if (buffer.length > 4 * 1024 * 1024) throw new Error("រូបភាពធំពេក។ អតិបរមា 4MB");

  const ext = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" }[match[1]];
  const folder = path.join(__dirname, "images");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, filename + "." + ext), buffer);
  return "/images/" + filename + "." + ext;
}

app.patch("/api/admin/settings", requireAdmin, async (req, res) => {
  try {
    const settings = await getSettings();

    for (const key of ["siteName", "telegramLink", "heroText"]) {
      if (req.body[key] !== undefined) settings[key] = String(req.body[key]).slice(0, 500);
    }
    if (req.body.publicPackages !== undefined) settings.publicPackages = req.body.publicPackages;
    if (req.body.resellerPrices !== undefined) settings.resellerPrices = req.body.resellerPrices;

    for (const key of ["publicPackages", "resellerPrices"]) {
      if (!Array.isArray(settings[key]) || settings[key].length > 100) {
        return res.status(400).json({ error: "បញ្ជីតម្លៃមិនត្រឹមត្រូវ" });
      }
      const seen = new Set();
      for (const p of settings[key]) {
        const robux = Number(p.robux);
        const price = Number(p.price);
        if (!Number.isInteger(robux) || robux <= 0 ||
            !Number.isFinite(price) || price <= 0 || price > 100000) {
          return res.status(400).json({ error: "តម្លៃ Robux មិនត្រឹមត្រូវ" });
        }
        if (seen.has(robux)) return res.status(400).json({ error: "មានកញ្ចប់ Robux ស្ទួនគ្នា" });
        seen.add(robux);
      }
    }

    if (req.body.qrImage) settings.paymentQr = saveImage(req.body.qrImage, "payment-qr");
    if (req.body.logoImage) settings.logo = saveImage(req.body.logoImage, "site-logo");
    if (req.body.backgroundImage) settings.background = saveImage(req.body.backgroundImage, "site-background");

    await pool.query(
      "UPDATE site_settings SET settings=$1::jsonb WHERE id=1",
      [JSON.stringify(settings)]
    );

    res.json({
      ok: true,
      message: "រក្សាទុកការកំណត់បានជោគជ័យ!",
      settings: {
        siteName: settings.siteName,
        telegramLink: settings.telegramLink,
        heroText: settings.heroText,
        paymentQr: settings.paymentQr,
        logo: settings.logo,
        background: settings.background
      }
    });
  } catch (e) {
    console.error(e);
    res.status(400).json({ error: e.message || "Cannot save settings" });
  }
});

// OWNER dashboard - same management sections and layout
app.get("/admin", (req, res) => {
  res.type("html").send(ADMIN_HTML);
});

const ADMIN_HTML = `<!DOCTYPE html>
<html lang="km"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>SAK STORE OWNER</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#050d1c;color:#f3f7ff;font-family:Arial}
main{max-width:1100px;margin:25px auto;padding:15px}
.box{background:#10213d;border:1px solid #29466f;border-radius:14px;padding:18px;margin:15px 0}
input,textarea{width:100%;padding:12px;border-radius:8px;border:1px solid #345;background:#071225;color:white;margin:7px 0}
textarea{min-height:140px}button{padding:10px 13px;border:0;border-radius:8px;color:white;background:#0878db;cursor:pointer;margin:4px}
.ok{background:#087b50}.no{background:#a83245}.muted{color:#aabbd5}.hidden{display:none!important}
.tabs{display:flex;flex-wrap:wrap;gap:5px}.stat{display:inline-block;background:#071225;border:1px solid #29466f;padding:14px;border-radius:10px;margin:5px;min-width:130px}
.card{padding:14px;border:1px solid #29466f;border-radius:10px;margin:10px 0;line-height:1.8;overflow-wrap:anywhere}
img.preview{max-width:180px;max-height:180px;display:block;margin:10px 0;background:white;padding:5px;border-radius:8px}
h1{color:#29c7ff}
</style></head><body><main>
<h1>👑 SAK STORE - OWNER</h1><p class="muted">ប្រព័ន្ធគ្រប់គ្រង Website</p>
<div class="box" id="loginBox"><h2>ចូល OWNER</h2>
<input id="pass" type="password" placeholder="Admin Password">
<button onclick="login()">ចូលប្រព័ន្ធ</button><p id="loginMsg"></p></div>
<div id="dashboard" class="hidden">
<div class="box"><button onclick="loadAll()">🔄 Refresh</button>
<button class="no" onclick="logout()">ចាកចេញ</button><div id="stats"></div></div>
<div class="box"><h2>📋 មុខងារ OWNER</h2><div class="tabs">
<button onclick="tab('settings')">ការកំណត់ Website</button>
<button onclick="tab('packages')">តម្លៃ Robux</button>
<button onclick="tab('wallets')">Wallet</button>
<button onclick="tab('orders')">Order</button>
<button onclick="tab('users')">អតិថិជន</button>
<button onclick="tab('resellers')">RESELLER</button></div></div>
<div class="box" id="settings"><h2>⚙️ កែព័ត៌មាន Website</h2>
<label>ឈ្មោះហាង</label><input id="siteName">
<label>Telegram Link</label><input id="telegramLink">
<label>អត្ថបទស្វាគមន៍</label><input id="heroText">
<label>QR បង់ប្រាក់</label><img id="qrPreview" class="preview">
<input type="file" id="qrFile" accept="image/png,image/jpeg,image/webp">
<label>Logo</label><img id="logoPreview" class="preview">
<input type="file" id="logoFile" accept="image/png,image/jpeg,image/webp">
<label>Background</label><img id="bgPreview" class="preview">
<input type="file" id="bgFile" accept="image/png,image/jpeg,image/webp">
<button class="ok" onclick="saveSettings()">រក្សាទុកការកំណត់</button></div>
<div class="box hidden" id="packages"><h2>💵 តម្លៃ Robux សាធារណៈ</h2>
<p class="muted">មួយជួរមួយកញ្ចប់៖ Robux,Price</p><textarea id="publicPackages"></textarea>
<h2>តម្លៃ RESELLER ឯកជន</h2><p class="muted">មិនបង្ហាញជាសាធារណៈទេ។ មួយជួរមួយកញ្ចប់៖ Robux,Price</p>
<textarea id="resellerPrices"></textarea><button class="ok" onclick="savePrices()">រក្សាទុកតម្លៃ</button></div>
<div class="box hidden" id="wallets"><h2>💰 សំណើដាក់ប្រាក់ / ដកប្រាក់</h2><div id="walletList"></div></div>
<div class="box hidden" id="orders"><h2>📦 ការកម្មង់ Robux</h2><div id="orderList"></div></div>
<div class="box hidden" id="users"><h2>👥 គណនីអតិថិជន</h2><div id="userList"></div></div>
<div class="box hidden" id="resellers"><h2>🤝 សំណើ RESELLER</h2><div id="resellerList"></div></div>
</div></main>
<script>
let key=sessionStorage.getItem("sakAdminPassword")||"";
const $=id=>document.getElementById(id);
function esc(v){return String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
async function call(url,method="GET",body){
 const r=await fetch(url,{method,headers:{"Content-Type":"application/json","x-admin-password":key},body:body?JSON.stringify(body):undefined});
 const d=await r.json().catch(()=>({}));if(!r.ok)throw Error(d.error||"មានបញ្ហា");return d;
}
async function login(){key=$("pass").value;if(!key)return;$("loginMsg").textContent="កំពុងពិនិត្យ...";
 try{await call("/api/admin/stats");sessionStorage.setItem("sakAdminPassword",key);show();}
 catch(e){$("loginMsg").textContent=e.message;}}
function show(){$("loginBox").classList.add("hidden");$("dashboard").classList.remove("hidden");loadAll();}
function logout(){key="";sessionStorage.removeItem("sakAdminPassword");$("dashboard").classList.add("hidden");$("loginBox").classList.remove("hidden");$("pass").value="";}
function tab(id){["settings","packages","wallets","orders","users","resellers"].forEach(x=>$(x).classList.toggle("hidden",x!==id));}
async function loadAll(){try{await Promise.all([loadStats(),loadSettings(),loadWallets(),loadOrders(),loadUsers(),loadResellers()]);}
 catch(e){alert(e.message);logout();}}
async function loadStats(){const s=await call("/api/admin/stats");$("stats").innerHTML=
 '<div class="stat">អតិថិជន<br><b>'+s.users+'</b></div>'+
 '<div class="stat">Order<br><b>'+s.orders+'</b></div>'+
 '<div class="stat">លក់បាន<br><b>$'+Number(s.completedSales).toFixed(2)+'</b></div>'+
 '<div class="stat">រង់ចាំ<br><b>'+s.pendingOrders+'</b></div>'+
 '<div class="stat">Reseller<br><b>'+s.resellers+'</b></div>';}
async function loadSettings(){const s=await call("/api/admin/settings");
 $("siteName").value=s.siteName||"";$("telegramLink").value=s.telegramLink||"";$("heroText").value=s.heroText||"";
 $("qrPreview").src=s.paymentQr||"/images/payment-qr.jpg";$("logoPreview").src=s.logo||"";$("bgPreview").src=s.background||"";
 $("publicPackages").value=(s.publicPackages||[]).map(x=>x.robux+","+x.price).join("\\n");
 $("resellerPrices").value=(s.resellerPrices||[]).map(x=>x.robux+","+x.price).join("\\n");}
function readPackages(id){return $(id).value.split("\\n").map(x=>x.trim()).filter(Boolean).map(line=>{
 const p=line.split(",");if(p.length!==2)throw Error("សូមប្រើទម្រង់ Robux,Price");return {robux:Number(p[0]),price:Number(p[1])};});}
async function imageData(id){const file=$(id).files[0];if(!file)return undefined;if(file.size>4*1024*1024)throw Error("រូបភាពធំពេក។ អតិបរមា 4MB");
 return await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(Error("មិនអាចអានរូបភាពបាន"));reader.readAsDataURL(file);});}
async function saveSettings(){try{const body={siteName:$("siteName").value,telegramLink:$("telegramLink").value,heroText:$("heroText").value};
 const qr=await imageData("qrFile"),logo=await imageData("logoFile"),bg=await imageData("bgFile");
 if(qr)body.qrImage=qr;if(logo)body.logoImage=logo;if(bg)body.backgroundImage=bg;
 await call("/api/admin/settings","PATCH",body);alert("រក្សាទុកបានជោគជ័យ!");loadSettings();}catch(e){alert(e.message);}}
async function savePrices(){try{await call("/api/admin/settings","PATCH",{publicPackages:readPackages("publicPackages"),resellerPrices:readPackages("resellerPrices")});alert("រក្សាទុកតម្លៃបានជោគជ័យ!");}
 catch(e){alert(e.message);}}
async function loadWallets(){const rows=await call("/api/admin/wallet-requests");$("walletList").innerHTML=rows.length?rows.map(x=>
 '<div class="card"><b>សំណើលេខ៖</b> '+esc(x.id)+'<br><b>គណនី៖</b> '+esc(x.username)+'<br>'+
 '<b>ប្រភេទ៖</b> '+(x.type==="deposit"?"ដាក់ប្រាក់":"ដកប្រាក់")+'<br><b>ចំនួន៖</b> $'+Number(x.amount).toFixed(2)+'<br>'+
 '<b>ព័ត៌មាន៖</b> '+esc(x.note||"")+'<br><b>ស្ថានភាព៖</b> '+esc(x.status)+
 (x.status==="pending"?'<br><button class="ok" onclick="reviewWallet('+x.id+',\\'approved\\')">អនុម័ត</button>'+
 '<button class="no" onclick="reviewWallet('+x.id+',\\'rejected\\')">បដិសេធ</button>':'')+'</div>').join(""):"មិនមានសំណើទេ";}
async function reviewWallet(id,status){if(!confirm("តើអ្នកចង់បន្តមែនទេ?"))return;try{await call("/api/admin/wallet-requests/"+id,"PATCH",{status});await loadWallets();await loadStats();alert("បានធ្វើបច្ចុប្បន្នភាព!");}catch(e){alert(e.message);}}
async function loadOrders(){const rows=await call("/api/admin/orders");$("orderList").innerHTML=rows.length?rows.map(x=>
 '<div class="card"><b>លេខ៖</b> '+esc(x.invoice_no)+'<br><b>អតិថិជន៖</b> '+esc(x.customer)+'<br>'+
 '<b>Roblox៖</b> '+esc(x.username)+'<br><b>Robux៖</b> '+esc(x.robux)+'<br>'+
 '<b>តម្លៃ៖</b> $'+Number(x.amount).toFixed(2)+' '+(x.price_type==="reseller"?"<b>RESELLER</b>":"")+'<br>'+
 '<b>ស្ថានភាព៖</b> '+esc(x.status)+'<br>'+
 '<button onclick="setOrder('+x.id+',\\'paid\\')">បានបង់</button>'+
 '<button onclick="setOrder('+x.id+',\\'processing\\')">កំពុងផ្ញើ</button>'+
 '<button class="ok" onclick="setOrder('+x.id+',\\'completed\\')">បានផ្ញើរួច</button>'+
 '<button class="no" onclick="setOrder('+x.id+',\\'rejected\\')">បដិសេធ</button></div>').join(""):"មិនមាន Order ទេ";}
async function setOrder(id,status){if(status==="paid"&&!confirm("តើអ្នកបានពិនិត្យប្រាក់ចូលពិតប្រាកដហើយឬនៅ?"))return;
 try{await call("/api/admin/orders/"+id,"PATCH",{status});await loadOrders();await loadStats();alert("បានកែស្ថានភាព Order!");}catch(e){alert(e.message);}}
async function loadUsers(){const rows=await call("/api/admin/users");$("userList").innerHTML=rows.length?rows.map(x=>
 '<div class="card"><b>គណនី៖</b> '+esc(x.username)+' '+(x.is_reseller?"<b>RESELLER ✓</b>":"")+'<br>'+
 '<b>ID៖</b> '+esc(x.id)+'<br><b>សមតុល្យ៖</b> $'+Number(x.balance).toFixed(2)+'<br>'+
 '<button class="ok" onclick="changeBalance('+x.id+',\\'add\\')">បន្ថែមប្រាក់</button>'+
 '<button class="no" onclick="changeBalance('+x.id+',\\'subtract\\')">ដកប្រាក់</button></div>').join(""):"មិនមានអតិថិជនទេ";}
async function changeBalance(id,action){const value=prompt("បញ្ចូលចំនួនប្រាក់ USD:");if(value===null)return;const amount=Number(value);
 if(!Number.isFinite(amount)||amount<=0)return alert("ចំនួនមិនត្រឹមត្រូវ");
 if(!confirm("តើអ្នកចង់ "+(action==="add"?"បន្ថែម":"ដក")+" $"+amount.toFixed(2)+" មែនទេ?"))return;
 try{await call("/api/admin/users/"+id+"/balance","PATCH",{action,amount});await loadUsers();alert("បានកែសមតុល្យរួចរាល់!");}catch(e){alert(e.message);}}
async function loadResellers(){const rows=await call("/api/admin/resellers");$("resellerList").innerHTML=rows.length?rows.map(x=>
 '<div class="card"><b>គណនី Website៖</b> '+esc(x.account_username||"គ្មានគណនីភ្ជាប់")+'<br>'+
 '<b>ឈ្មោះ៖</b> '+esc(x.name)+'<br><b>Telegram៖</b> '+esc(x.telegram)+'<br>'+
 '<b>ទំនាក់ទំនង៖</b> '+esc(x.contact||"")+'<br><b>ស្ថានភាព៖</b> '+esc(x.status)+
 (x.status==="pending"?'<br><button class="ok" onclick="reviewReseller('+x.id+',\\'approved\\')">អនុម័ត</button>'+
 '<button class="no" onclick="reviewReseller('+x.id+',\\'rejected\\')">បដិសេធ</button>':'')+'</div>').join(""):"មិនមានពាក្យសុំទេ";}
async function reviewReseller(id,status){if(!confirm(status==="approved"?"អនុម័តគណនីនេះជា RESELLER មែនទេ?":"បដិសេធពាក្យសុំនេះមែនទេ?"))return;
 try{await call("/api/admin/resellers/"+id,"PATCH",{status});await loadResellers();await loadUsers();await loadStats();alert("បានធ្វើបច្ចុប្បន្នភាព!");}catch(e){alert(e.message);}}
if(key){call("/api/admin/stats").then(show).catch(logout);}
</script></body></html>`;

// Database and server startup
async function start() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS site_settings(
      id INTEGER PRIMARY KEY CHECK(id=1),
      settings JSONB NOT NULL
    )
  `);

  await pool.query(
    `INSERT INTO site_settings(id,settings)
     VALUES(1,$1::jsonb) ON CONFLICT(id) DO NOTHING`,
    [JSON.stringify(DEFAULT_SETTINGS)]
  );

  await pool.query(`
    CREATE TABLE IF NOT EXISTS users(
      id BIGSERIAL PRIMARY KEY,
      username VARCHAR(24) NOT NULL,
      username_lower VARCHAR(24) UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      balance NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK(balance>=0),
      is_reseller BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  await pool.query(`
    ALTER TABLE users
    ADD COLUMN IF NOT EXISTS is_reseller BOOLEAN NOT NULL DEFAULT FALSE
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS reseller_applications(
      id BIGSERIAL PRIMARY KEY,
      user_id BIGINT REFERENCES users(id) ON DELETE CASCADE,
      name VARCHAR(80) NOT NULL,
      telegram VARCHAR(100) UNIQUE NOT NULL,
      contact VARCHAR(100),
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  await pool.query(`
    ALTER TABLE reseller_applications
    ADD COLUMN IF NOT EXISTS user_id BIGINT REFERENCES users(id) ON DELETE CASCADE
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_sessions(
      id BIGSERIAL PRIMARY KEY,
      user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT UNIQUE NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      expires_at TIMESTAMPTZ DEFAULT NOW()+INTERVAL '30 days'
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS orders(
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
    ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS price_type VARCHAR(20) NOT NULL DEFAULT 'public'
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS wallet_requests(
      id BIGSERIAL PRIMARY KEY,
      user_id BIGINT NOT NULL REFERENCES users(id),
      type VARCHAR(20) NOT NULL CHECK(type IN('deposit','withdraw')),
      amount NUMERIC(12,2) NOT NULL,
      note TEXT,
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      created_at TIMESTAMPTZ DEFAULT NOW(),
      reviewed_at TIMESTAMPTZ
    )
  `);

  await pool.query("CREATE INDEX IF NOT EXISTS orders_user_idx ON orders(user_id,created_at DESC)");
  await pool.query("CREATE INDEX IF NOT EXISTS wallet_requests_user_idx ON wallet_requests(user_id,created_at DESC)");

  await pool.query(`
    UPDATE orders SET invoice_no='K'||LPAD(id::text,5,'0')
    WHERE invoice_no IS NULL
  `);

  const port = process.env.PORT || 3000;
  app.listen(port, () => console.log("SAK STORE running on port " + port));
}

start().catch(e => {
  console.error("Startup error:", e);
  process.exit(1);
});
