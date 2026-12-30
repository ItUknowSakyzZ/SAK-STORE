
const express = require("express");
const path = require("path");
const crypto = require("crypto");
const { promisify } = require("util");
const { Pool } = require("pg");

const app = express();
const scrypt = promisify(crypto.scrypt);

app.use(express.json({ limit: "1mb" }));
app.use("/images", express.static(path.join(__dirname, "images")));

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
  const r = await pool.query("SELECT settings FROM site_settings WHERE id=1");
  return r.rows[0]?.settings || DEFAULT_SETTINGS;
}
async function transaction(callback) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await callback(client);
    await client.query("COMMIT");
    return result;
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}

// ADMIN authentication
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

// CUSTOMER authentication
async function requireUser(req, res, next) {
  try {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!token) {
      return res.status(401).json({ error: "សូមចូលគណនីជាមុនសិន" });
    }

    const r = await pool.query(
      `SELECT u.id,u.username
       FROM user_sessions s JOIN users u ON u.id=s.user_id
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

// Main website
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

// Owner dashboard is built into this server.js
app.get("/admin", (req, res) => {
  res.type("html").send(ADMIN_HTML);
});

// Public settings - reseller prices are never exposed here
app.get("/api/settings", async (req, res) => {
  try {
    const s = await getSettings();
    res.json({
      siteName: s.siteName,
      telegramLink: s.telegramLink,
      heroText: s.heroText,
      paymentQr: "/images/payment-qr.jpg",
      publicPackages: s.publicPackages
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Cannot load settings" });
  }
});

// Robux stock
app.get("/api/stock", async (req, res) => {
  try {
    if (!API_KEY) {
      return res.status(500).json({ error: "API Key មិនទាន់កំណត់" });
    }
    const r = await fetch(API_URL, {
      headers: { Authorization: `Bearer ${API_KEY}` }
    });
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

    const user = await transaction(async c => {
      const r = await c.query(
        `INSERT INTO users(username,username_lower,password_hash,password_salt)
         VALUES($1,$2,$3,$4) RETURNING id,username`,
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
    if (e.code === "23505") {
      return res.status(409).json({ error: "Username នេះមានអ្នកប្រើរួចហើយ" });
    }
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
      `SELECT id,username,password_hash,password_salt
       FROM users WHERE username_lower=$1`,
      [username]
    );
    if (!r.rows.length) {
      return res.status(401).json({ error: "Username ឬ Password មិនត្រឹមត្រូវទេ" });
    }

    const u = r.rows[0];
    const calculated = await scrypt(password, u.password_salt, 64);
    const saved = Buffer.from(u.password_hash, "hex");
    if (calculated.length !== saved.length ||
        !crypto.timingSafeEqual(calculated, saved)) {
      return res.status(401).json({ error: "Username ឬ Password មិនត្រឹមត្រូវទេ" });
    }

    const token = makeToken();
    await pool.query(
      "INSERT INTO user_sessions(user_id,token_hash) VALUES($1,$2)",
      [u.id, hashToken(token)]
    );
    res.json({ ok: true, token, user: { id: u.id, username: u.username } });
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

// Wallet balance
app.get("/api/wallet", requireUser, async (req, res) => {
  try {
    const r = await pool.query(
      "SELECT username,balance FROM users WHERE id=$1",
      [req.user.id]
    );
    res.json({
      username: r.rows[0].username,
      balance: money(r.rows[0].balance)
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Cannot load wallet" });
  }
});

// Deposit and withdrawal request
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
  if (type === "deposit" && !note) {
    return res.status(400).json({ error: "សូមបញ្ចូលលេខប្រតិបត្តិការ ឬព័ត៌មានបង់ប្រាក់" });
  }

  try {
    const request = await transaction(async c => {
      if (type === "withdraw") {
        const u = await c.query(
          "SELECT balance FROM users WHERE id=$1 FOR UPDATE",
          [req.user.id]
        );
        if (!u.rows.length || Number(u.rows[0].balance) < amount) {
          const e = new Error("សមតុល្យរបស់អ្នកមិនគ្រប់គ្រាន់ទេ");
          e.status = 400;
          throw e;
        }
        await c.query(
          "UPDATE users SET balance=balance-$1 WHERE id=$2",
          [amount, req.user.id]
        );
      }

      const r = await c.query(
        `INSERT INTO wallet_requests(user_id,type,amount,note,status)
         VALUES($1,$2,$3,$4,'pending') RETURNING id`,
        [req.user.id, type, amount, note]
      );
      return r.rows[0];
    });

    await telegramText(
      `💰 SAK STORE - ${type.toUpperCase()} REQUEST\n` +
      `User: ${req.user.username}\nAmount: $${amount.toFixed(2)}\n` +
      `Note: ${note || "None"}\nRequest ID: ${request.id}\nStatus: Pending`
    );

    res.json({
      ok: true,
      requestId: request.id,
      message: "បានផ្ញើសំណើទៅម្ចាស់ហាងហើយ"
    });
  } catch (e) {
    console.error(e);
    res.status(e.status || 500).json({ error: e.message || "Cannot create request" });
  }
});

// Customer request history
app.get("/api/wallet/requests", requireUser, async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT id,type,amount,note,status,created_at
       FROM wallet_requests WHERE user_id=$1 ORDER BY created_at DESC`,
      [req.user.id]
    );
    res.json({ requests: r.rows });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Cannot load requests" });
  }
});

// Create Robux order after customer confirms payment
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
    const product = (s.publicPackages || []).find(x => Number(x.robux) === robux);
    if (!product) return res.status(400).json({ error: "មិនមានកញ្ចប់ Robux នេះទេ" });

    const amount = money(product.price);
    const order = await transaction(async c => {
      const r = await c.query(
        `INSERT INTO orders(user_id,username,robux,amount,status)
         VALUES($1,$2,$3,$4,'payment_submitted') RETURNING *`,
        [req.user.id, username, robux, amount]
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
      `🛒 SAK STORE - NEW ORDER\nInvoice: ${order.invoice_no}\n` +
      `Customer: ${req.user.username}\nRoblox: ${username}\n` +
      `Robux: ${robux}\nAmount: $${amount.toFixed(2)}\n` +
      `Customer says payment sent. Verify manually.`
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
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "មិនអាចបង្កើត Order បានទេ" });
  }
});

// Customer sees own orders only
app.get("/api/orders", requireUser, async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT invoice_no AS id,username,robux,amount,status,created_at
       FROM orders WHERE user_id=$1 ORDER BY created_at DESC`,
      [req.user.id]
    );
    res.json({ orders: r.rows });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Cannot load orders" });
  }
});

// Owner: list all wallet requests
app.get("/api/admin/wallet-requests", requireAdmin, async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT r.id,r.user_id,r.type,r.amount,r.note,r.status,r.created_at,
              u.username
       FROM wallet_requests r JOIN users u ON u.id=r.user_id
       ORDER BY r.created_at DESC LIMIT 500`
    );
    res.json(r.rows);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Database error" });
  }
});

// Owner: approve/reject deposit or withdrawal
app.patch("/api/admin/wallet-requests/:id", requireAdmin, async (req, res) => {
  const status = req.body.status;
  if (!["approved", "rejected"].includes(status)) {
    return res.status(400).json({ error: "Invalid status" });
  }

  try {
    const request = await transaction(async c => {
      const r = await c.query(
        "SELECT * FROM wallet_requests WHERE id=$1 FOR UPDATE",
        [req.params.id]
      );
      if (!r.rows.length) {
        const e = new Error("រកមិនឃើញសំណើនេះទេ");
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
        await c.query(
          "UPDATE users SET balance=balance+$1 WHERE id=$2",
          [row.amount, row.user_id]
        );
      }
      if (row.type === "withdraw" && status === "rejected") {
        await c.query(
          "UPDATE users SET balance=balance+$1 WHERE id=$2",
          [row.amount, row.user_id]
        );
      }

      const updated = await c.query(
        `UPDATE wallet_requests SET status=$1,reviewed_at=NOW()
         WHERE id=$2 RETURNING *`,
        [status, row.id]
      );
      return updated.rows[0];
    });

    res.json({ ok: true, request });
  } catch (e) {
    console.error(e);
    res.status(e.status || 500).json({ error: e.message || "Cannot update request" });
  }
});

// Owner: list orders
app.get("/api/admin/orders", requireAdmin, async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT o.*,u.username AS customer FROM orders o
       JOIN users u ON u.id=o.user_id
       ORDER BY o.created_at DESC LIMIT 500`
    );
    res.json(r.rows);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Database error" });
  }
});

// Owner: update order status
app.patch("/api/admin/orders/:id", requireAdmin, async (req, res) => {
  const allowed = ["payment_submitted", "paid", "processing", "completed", "rejected"];
  const status = req.body.status;
  if (!allowed.includes(status)) {
    return res.status(400).json({ error: "Invalid order status" });
  }
  try {
    const r = await pool.query(
      "UPDATE orders SET status=$1,updated_at=NOW() WHERE id=$2 RETURNING *",
      [status, req.params.id]
    );
    if (!r.rows.length) return res.status(404).json({ error: "Order not found" });
    res.json({ ok: true, order: r.rows[0] });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Cannot update order" });
  }
});

// Reseller application
app.post("/api/reseller/apply", async (req, res) => {
  try {
    const name = String(req.body.name || "").trim();
    const telegram = String(req.body.telegram || "").trim();
    const contact = String(req.body.contact || "").trim();
    if (!name || !telegram) {
      return res.status(400).json({ error: "សូមបំពេញឈ្មោះ និង Telegram" });
    }

    const r = await pool.query(
      `INSERT INTO reseller_applications(name,telegram,contact)
       VALUES($1,$2,$3) RETURNING id`,
      [name, telegram, contact]
    );

    await telegramText(
      `📩 RESELLER APPLICATION\nName: ${name}\nTelegram: ${telegram}\n` +
      `Contact: ${contact || "None"}\nID: ${r.rows[0].id}`
    );
    res.json({ ok: true, message: "បានផ្ញើពាក្យស្នើសុំរួចរាល់!" });
  } catch (e) {
    if (e.code === "23505") {
      return res.status(409).json({ error: "Telegram នេះបានចុះឈ្មោះរួចហើយ" });
    }
    console.error(e);
    res.status(500).json({ error: "មានបញ្ហាក្នុងការចុះឈ្មោះ" });
  }
});

// Owner: reseller applications
app.get("/api/admin/resellers", requireAdmin, async (req, res) => {
  try {
    const r = await pool.query(
      "SELECT * FROM reseller_applications ORDER BY created_at DESC"
    );
    res.json(r.rows);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Database error" });
  }
});
app.patch("/api/admin/resellers/:id", requireAdmin, async (req, res) => {
  const status = req.body.status;
  if (!["approved", "rejected"].includes(status)) {
    return res.status(400).json({ error: "Invalid status" });
  }
  try {
    const r = await pool.query(
      "UPDATE reseller_applications SET status=$1 WHERE id=$2 RETURNING *",
      [status, req.params.id]
    );
    if (!r.rows.length) return res.status(404).json({ error: "Not found" });
    res.json({ ok: true, reseller: r.rows[0] });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Database error" });
  }
});

// Owner settings
app.get("/api/admin/settings", requireAdmin, async (req, res) => {
  try {
    res.json(await getSettings());
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Cannot load settings" });
  }
});
app.patch("/api/admin/settings", requireAdmin, async (req, res) => {
  try {
    const allowed = ["siteName", "telegramLink", "heroText", "paymentQr", "publicPackages", "resellerPrices"];
    const settings = await getSettings();
    for (const key of allowed) {
      if (req.body[key] !== undefined) settings[key] = req.body[key];
    }

    for (const key of ["publicPackages", "resellerPrices"]) {
      if (!Array.isArray(settings[key])) {
        return res.status(400).json({ error: "Invalid price list" });
      }
      for (const p of settings[key]) {
        if (!Number.isInteger(Number(p.robux)) || Number(p.robux) <= 0 ||
            !Number.isFinite(Number(p.price)) || Number(p.price) <= 0) {
          return res.status(400).json({ error: "Invalid price" });
        }
      }
    }

    await pool.query(
      "UPDATE site_settings SET settings=$1::jsonb WHERE id=1",
      [JSON.stringify(settings)]
    );
    res.json({ ok: true, message: "រក្សាទុកការកំណត់បានជោគជ័យ!" });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Cannot save settings" });
  }
});

// Admin dashboard page
const ADMIN_HTML = `<!doctype html>
<html lang="km"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>SAK STORE ADMIN</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#071225;color:#f3f7ff;font-family:Arial}
main{max-width:1000px;margin:25px auto;padding:15px}
.box{background:#10213d;border:1px solid #29466f;border-radius:14px;padding:18px;margin:15px 0}
input{width:100%;padding:13px;border-radius:8px;border:1px solid #345;background:#071225;color:white;margin:8px 0}
button{padding:10px 13px;border:0;border-radius:8px;color:white;background:#0878db;cursor:pointer;margin:4px}
.ok{background:#087b50}.no{background:#a83245}.muted{color:#aabbd5}
.card{padding:14px;border:1px solid #29466f;border-radius:10px;margin:10px 0;line-height:1.8;overflow-wrap:anywhere}
.hidden{display:none}
</style></head><body><main>
<h1>👑 SAK STORE - ម្ចាស់ហាង</h1>
<div class="box" id="loginBox">
<h3>ចូល ADMIN</h3>
<p class="muted">បញ្ចូល ADMIN_PASSWORD ដែលបានកំណត់នៅ Render។</p>
<input id="pass" type="password" placeholder="Admin Password">
<button onclick="login()">ចូលប្រព័ន្ធ</button><p id="loginMsg"></p>
</div>
<div id="dashboard" class="hidden">
<button onclick="loadAll()">🔄 Refresh</button>
<button onclick="logout()" class="no">ចាកចេញ</button>
<div class="box"><h2>💰 សំណើដាក់ប្រាក់ / ដកប្រាក់</h2><div id="wallets">កំពុងទាញទិន្នន័យ...</div></div>
<div class="box"><h2>📦 ការកម្មង់ Robux</h2><div id="orders">កំពុងទាញទិន្នន័យ...</div></div>
<div class="box"><h2>🤝 RESELLER</h2><div id="resellers">កំពុងទាញទិន្នន័យ...</div></div>
</div></main>
<script>
let key=sessionStorage.getItem("sakAdminPassword")||"";
const $=id=>document.getElementById(id);
function esc(v){return String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
async function call(url,method="GET",body){const r=await fetch(url,{method,headers:{"Content-Type":"application/json","x-admin-password":key},body:body?JSON.stringify(body):undefined});const d=await r.json().catch(()=>({}));if(!r.ok)throw Error(d.error||"មានបញ្ហា");return d;}
function login(){key=$("pass").value;if(!key)return;$("loginMsg").textContent="កំពុងពិនិត្យ...";call("/api/admin/wallet-requests").then(()=>{sessionStorage.setItem("sakAdminPassword",key);show();}).catch(e=>$("loginMsg").textContent=e.message);}
function show(){$("loginBox").classList.add("hidden");$("dashboard").classList.remove("hidden");loadAll();}
function logout(){key="";sessionStorage.removeItem("sakAdminPassword");$("dashboard").classList.add("hidden");$("loginBox").classList.remove("hidden");$("pass").value="";}
async function loadAll(){try{await Promise.all([loadWallets(),loadOrders(),loadResellers()]);}catch(e){alert(e.message);logout();}}
async function loadWallets(){const rows=await call("/api/admin/wallet-requests");$("wallets").innerHTML=rows.length?rows.map(x=>'<div class="card"><b>សំណើលេខ៖</b> '+esc(x.id)+'<br><b>គណនី៖</b> '+esc(x.username)+'<br><b>ប្រភេទ៖</b> '+(x.type==="deposit"?"ដាក់ប្រាក់":"ដកប្រាក់")+'<br><b>ចំនួន៖</b> $'+Number(x.amount).toFixed(2)+'<br><b>ព័ត៌មាន៖</b> '+esc(x.note||"មិនមាន")+'<br><b>ស្ថានភាព៖</b> '+esc(x.status)+(x.status==="pending"?'<br><button class="ok" onclick="reviewWallet('+x.id+',\\'approved\\')">អនុម័ត</button><button class="no" onclick="reviewWallet('+x.id+',\\'rejected\\')">បដិសេធ</button>':'')+'</div>').join(""):"មិនមានសំណើទេ";}
async function reviewWallet(id,status){if(!confirm(status==="approved"?"តើបានពិនិត្យប្រាក់ចូលហើយ និងចង់អនុម័តមែនទេ?":"តើចង់បដិសេធសំណើនេះមែនទេ?"))return;try{await call("/api/admin/wallet-requests/"+id,"PATCH",{status});alert("បានធ្វើបច្ចុប្បន្នភាពហើយ");loadWallets();}catch(e){alert(e.message);}}
async function loadOrders(){const rows=await call("/api/admin/orders");$("orders").innerHTML=rows.length?rows.map(x=>'<div class="card"><b>លេខ៖</b> '+esc(x.invoice_no)+'<br><b>អតិថិជន៖</b> '+esc(x.customer)+'<br><b>Roblox៖</b> '+esc(x.username)+'<br><b>Robux៖</b> '+esc(x.robux)+'<br><b>តម្លៃ៖</b> $'+Number(x.amount).toFixed(2)+'<br><b>ស្ថានភាព៖</b> '+esc(x.status)+'<br><button onclick="setOrder('+x.id+',\\'paid\\')">បានបង់</button><button onclick="setOrder('+x.id+',\\'processing\\')">កំពុងផ្ញើ</button><button class="ok" onclick="setOrder('+x.id+',\\'completed\\')">បានផ្ញើរួច</button><button class="no" onclick="setOrder('+x.id+',\\'rejected\\')">បដិសេធ</button></div>').join(""):"មិនមាន Order ទេ";}
async function setOrder(id,status){try{await call("/api/admin/orders/"+id,"PATCH",{status});loadOrders();}catch(e){alert(e.message);}}
async function loadResellers(){const rows=await call("/api/admin/resellers");$("resellers").innerHTML=rows.length?rows.map(x=>'<div class="card"><b>ឈ្មោះ៖</b> '+esc(x.name)+'<br><b>Telegram៖</b> '+esc(x.telegram)+'<br><b>ទំនាក់ទំនង៖</b> '+esc(x.contact||"")+'<br><b>ស្ថានភាព៖</b> '+esc(x.status)+'<br><button class="ok" onclick="reviewReseller('+x.id+',\\'approved\\')">អនុម័ត</button><button class="no" onclick="reviewReseller('+x.id+',\\'rejected\\')">បដិសេធ</button></div>').join(""):"មិនមានពាក្យសុំទេ";}
async function reviewReseller(id,status){try{await call("/api/admin/resellers/"+id,"PATCH",{status});loadResellers();}catch(e){alert(e.message);}}
if(key){call("/api/admin/wallet-requests").then(show).catch(()=>logout());}
</script></body></html>`;

// Telegram helper is declared here for route handlers above
// (function declaration is hoisted)
async function telegramText(text) {
  if (!process.env.TELEGRAM_BOT_TOKEN || !process.env.TELEGRAM_CHAT_ID) return;
  try {
    await fetch(
      `https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: process.env.TELEGRAM_CHAT_ID,
          text
        })
      }
    );
  } catch (e) {
    console.error("Telegram error:", e);
  }
}

// Create database tables and start server
async function start() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS site_settings(
      id INTEGER PRIMARY KEY CHECK(id=1),settings JSONB NOT NULL
    )
  `);
  await pool.query(
    `INSERT INTO site_settings(id,settings) VALUES(1,$1::jsonb)
     ON CONFLICT(id) DO NOTHING`,
    [JSON.stringify(DEFAULT_SETTINGS)]
  );

  await pool.query(`
    CREATE TABLE IF NOT EXISTS reseller_applications(
      id BIGSERIAL PRIMARY KEY,name VARCHAR(80) NOT NULL,
      telegram VARCHAR(32) UNIQUE NOT NULL,contact VARCHAR(100),
      status VARCHAR(20) DEFAULT 'pending',created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users(
      id BIGSERIAL PRIMARY KEY,username VARCHAR(24) NOT NULL,
      username_lower VARCHAR(24) UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,password_salt TEXT NOT NULL,
      balance NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK(balance>=0),
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_sessions(
      id BIGSERIAL PRIMARY KEY,
      user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT UNIQUE NOT NULL,created_at TIMESTAMPTZ DEFAULT NOW(),
      expires_at TIMESTAMPTZ DEFAULT NOW()+INTERVAL '30 days'
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS orders(
      id BIGSERIAL PRIMARY KEY,invoice_no VARCHAR(40) UNIQUE,
      user_id BIGINT NOT NULL REFERENCES users(id),
      username VARCHAR(40) NOT NULL,robux INTEGER NOT NULL,
      amount NUMERIC(12,2) NOT NULL,
      status VARCHAR(30) NOT NULL DEFAULT 'payment_submitted',
      created_at TIMESTAMPTZ DEFAULT NOW(),updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS wallet_requests(
      id BIGSERIAL PRIMARY KEY,user_id BIGINT NOT NULL REFERENCES users(id),
      type VARCHAR(20) NOT NULL CHECK(type IN('deposit','withdraw')),
      amount NUMERIC(12,2) NOT NULL,note TEXT,
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      created_at TIMESTAMPTZ DEFAULT NOW(),reviewed_at TIMESTAMPTZ
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS orders_user_idx ON orders(user_id,created_at DESC)
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS wallet_requests_user_idx ON wallet_requests(user_id,created_at DESC)
  `);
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
