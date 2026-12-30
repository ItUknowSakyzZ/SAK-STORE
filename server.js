
const express = require("express");
const path = require("path");
const crypto = require("crypto");
const fs = require("fs");
const { Pool } = require("pg");

const app = express();

app.use(express.json({ limit: "8mb" }));
app.use("/images", express.static(path.join(__dirname, "images")));

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL
    ? { rejectUnauthorized: false }
    : false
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
  return crypto.randomBytes(32).toString("hex");
}

function money(value) {
  return Math.round(Number(value) * 100) / 100;
}

function validAmount(value) {
  return Number.isFinite(Number(value)) &&
    Number(value) > 0 &&
    Number(value) <= 100000;
}

function telegramText(message) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;

  if (!token || !chatId) return Promise.resolve();

  return fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text: message
    })
  }).catch(err => console.error("Telegram error:", err.message));
}

// SETTINGS - DATABASE ចាស់ប្រើ id និង settings
async function getSettings() {
  const result = await pool.query(
    "SELECT settings FROM site_settings WHERE id = 1"
  );

  return {
    ...DEFAULT_SETTINGS,
    ...(result.rows[0]?.settings || {})
  };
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

async function requireUser(req, res, next) {
  try {
    const token = (req.headers.authorization || "").replace(/^Bearer /, "");

    if (!token) {
      return res.status(401).json({
        error: "សូមចូលគណនីជាមុនសិន"
      });
    }

    const result = await pool.query(
      `SELECT u.id, u.username
       FROM user_sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.expires_at > NOW()`,
      [hashToken(token)]
    );

    if (!result.rows.length) {
      return res.status(401).json({
        error: "Session ផុតកំណត់ សូមចូលម្ដងទៀត"
      });
    }

    req.user = result.rows[0];
    next();
  } catch (error) {
    console.error("User authentication error:", error);
    res.status(500).json({
      error: "មានបញ្ហាក្នុងការផ្ទៀងផ្ទាត់គណនី"
    });
  }
}

function requireAdmin(req, res, next) {
  const password = req.headers["x-admin-password"];

  if (!process.env.ADMIN_PASSWORD ||
      password !== process.env.ADMIN_PASSWORD) {
    return res.status(401).json({
      error: "Admin password មិនត្រឹមត្រូវ"
    });
  }

  next();
}

// DATABASE
async function initDatabase() {
  // បង្កើតតារាង Settings តាមរចនាសម្ព័ន្ធ id/settings
  await pool.query(`
    CREATE TABLE IF NOT EXISTS site_settings (
      id INTEGER PRIMARY KEY,
      settings JSONB NOT NULL
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      username VARCHAR(24) UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      balance NUMERIC(12,2) DEFAULT 0,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS user_sessions (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT UNIQUE NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS orders (
      id SERIAL PRIMARY KEY,
      invoice_no VARCHAR(30) UNIQUE,
      user_id INTEGER REFERENCES users(id),
      username VARCHAR(100) NOT NULL,
      robux INTEGER NOT NULL,
      amount NUMERIC(12,2) NOT NULL,
      status VARCHAR(30) DEFAULT 'awaiting_payment',
      payment_method VARCHAR(20) DEFAULT 'khqr',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS wallet_requests (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id),
      type VARCHAR(20) NOT NULL,
      amount NUMERIC(12,2) NOT NULL,
      note TEXT,
      status VARCHAR(20) DEFAULT 'pending',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS reseller_applications (
      id SERIAL PRIMARY KEY,
      name VARCHAR(80),
      telegram VARCHAR(50),
      contact VARCHAR(100),
      status VARCHAR(20) DEFAULT 'pending',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);

  await pool.query(`
    ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS payment_method VARCHAR(20) DEFAULT 'khqr'
  `);

  await pool.query(`
    ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS invoice_no VARCHAR(30)
  `);

  await pool.query(`
    ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS status VARCHAR(30) DEFAULT 'awaiting_payment'
  `);

  // បញ្ចូល Settings ដំបូង បើមិនទាន់មាន
  await pool.query(
    `INSERT INTO site_settings(id, settings)
     VALUES(1, $1)
     ON CONFLICT(id) DO NOTHING`,
    [JSON.stringify(DEFAULT_SETTINGS)]
  );

  console.log("Database initialized successfully");
}

// HOME
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

// PUBLIC SETTINGS
app.get("/api/settings", async (req, res) => {
  try {
    const s = await getSettings();

    res.json({
      siteName: s.siteName,
      telegramLink: s.telegramLink,
      heroText: s.heroText,
      paymentQr: s.paymentQr,
      logo: s.logo,
      background: s.background,
      publicPackages: s.publicPackages
    });
  } catch (error) {
    console.error("Settings error:", error);
    res.status(500).json({
      error: "មិនអាចទាញ Settings បានទេ"
    });
  }
});

// STOCK
app.get("/api/stock", async (req, res) => {
  try {
    if (!API_KEY) {
      return res.status(503).json({
        error: "មិនទាន់កំណត់ API KEY"
      });
    }

    const response = await fetch(API_URL, {
      headers: {
        Authorization: `Bearer ${API_KEY}`
      }
    });

    const data = await response.json();
    res.status(response.status).json(data);
  } catch (error) {
    console.error("Stock error:", error);
    res.status(500).json({
      error: "មិនអាចទាញស្តុកបានទេ"
    });
  }
});

// REGISTER
app.post("/api/auth/register", async (req, res) => {
  try {
    const username = String(req.body.username || "").trim();
    const password = String(req.body.password || "");

    if (!/^[a-zA-Z0-9_]{3,24}$/.test(username)) {
      return res.status(400).json({
        error: "Username ត្រូវមាន 3-24 តួ និងប្រើតែអក្សរ លេខ ឬ _"
      });
    }

    if (password.length < 8) {
      return res.status(400).json({
        error: "Password ត្រូវមានយ៉ាងតិច 8 តួ"
      });
    }

    const salt = crypto.randomBytes(16).toString("hex");

    const derived = await new Promise((resolve, reject) => {
      crypto.scrypt(password, salt, 64, (err, key) => {
        if (err) reject(err);
        else resolve(key.toString("hex"));
      });
    });

    const passwordHash = `${salt}:${derived}`;

    const result = await pool.query(
      `INSERT INTO users(username, password_hash)
       VALUES($1, $2)
       RETURNING id, username`,
      [username, passwordHash]
    );

    const token = makeToken();

    await pool.query(
      `INSERT INTO user_sessions(user_id, token_hash, expires_at)
       VALUES($1, $2, NOW() + INTERVAL '30 days')`,
      [result.rows[0].id, hashToken(token)]
    );

    res.json({
      token,
      username
    });
  } catch (error) {
    console.error("Register error:", error);

    if (error.code === "23505") {
      return res.status(400).json({
        error: "Username នេះមានអ្នកប្រើរួចហើយ"
      });
    }

    res.status(500).json({
      error: "មិនអាចបង្កើតគណនីបានទេ"
    });
  }
});

// LOGIN
app.post("/api/auth/login", async (req, res) => {
  try {
    const username = String(req.body.username || "").trim();
    const password = String(req.body.password || "");

    const result = await pool.query(
      "SELECT * FROM users WHERE LOWER(username) = LOWER($1)",
      [username]
    );

    if (!result.rows.length) {
      return res.status(401).json({
        error: "Username ឬ Password មិនត្រឹមត្រូវ"
      });
    }

    const user = result.rows[0];
    const [salt, oldHash] = user.password_hash.split(":");

    const newHash = await new Promise((resolve, reject) => {
      crypto.scrypt(password, salt, 64, (err, key) => {
        if (err) reject(err);
        else resolve(key.toString("hex"));
      });
    });

    const oldBuffer = Buffer.from(oldHash, "hex");
    const newBuffer = Buffer.from(newHash, "hex");

    if (
      oldBuffer.length !== newBuffer.length ||
      !crypto.timingSafeEqual(oldBuffer, newBuffer)
    ) {
      return res.status(401).json({
        error: "Username ឬ Password មិនត្រឹមត្រូវ"
      });
    }

    const token = makeToken();

    await pool.query(
      `INSERT INTO user_sessions(user_id, token_hash, expires_at)
       VALUES($1, $2, NOW() + INTERVAL '30 days')`,
      [user.id, hashToken(token)]
    );

    res.json({
      token,
      username: user.username
    });
  } catch (error) {
    console.error("Login error:", error);
    res.status(500).json({
      error: "មានបញ្ហាក្នុងការចូលគណនី"
    });
  }
});

// LOGOUT
app.post("/api/auth/logout", requireUser, async (req, res) => {
  const token = (req.headers.authorization || "").replace(/^Bearer /, "");

  await pool.query(
    "DELETE FROM user_sessions WHERE token_hash = $1",
    [hashToken(token)]
  );

  res.json({ success: true });
});

// WALLET BALANCE
app.get("/api/wallet", requireUser, async (req, res) => {
  const result = await pool.query(
    "SELECT username, balance FROM users WHERE id = $1",
    [req.user.id]
  );

  res.json(result.rows[0]);
});

// WALLET DEPOSIT / WITHDRAW
app.post("/api/wallet/:type", requireUser, async (req, res) => {
  try {
    const type = req.params.type;
    const amount = money(req.body.amount);
    const note = String(req.body.note || "").slice(0, 300);

    if (!["deposit", "withdraw"].includes(type)) {
      return res.status(400).json({
        error: "ប្រភេទសំណើមិនត្រឹមត្រូវ"
      });
    }

    if (!validAmount(amount)) {
      return res.status(400).json({
        error: "ចំនួនប្រាក់មិនត្រឹមត្រូវ"
      });
    }

    const requestId = await transaction(async client => {
      if (type === "withdraw") {
        const user = await client.query(
          "SELECT balance FROM users WHERE id = $1 FOR UPDATE",
          [req.user.id]
        );

        if (
          !user.rows.length ||
          Number(user.rows[0].balance) < amount
        ) {
          throw new Error("សមតុល្យមិនគ្រប់គ្រាន់");
        }

        await client.query(
          "UPDATE users SET balance = balance - $1 WHERE id = $2",
          [amount, req.user.id]
        );
      }

      const result = await client.query(
        `INSERT INTO wallet_requests(user_id, type, amount, note)
         VALUES($1, $2, $3, $4)
         RETURNING id`,
        [req.user.id, type, amount, note]
      );

      return result.rows[0].id;
    });

    telegramText(
      `💰 SAK STORE WALLET REQUEST\n` +
      `User: ${req.user.username}\n` +
      `Type: ${type}\n` +
      `Amount: $${amount.toFixed(2)}\n` +
      `Note: ${note}\n` +
      `Request: ${requestId}`
    );

    res.json({
      success: true,
      requestId
    });
  } catch (error) {
    res.status(400).json({
      error: error.message
    });
  }
});

// CREATE ORDER
app.post("/api/orders", requireUser, async (req, res) => {
  try {
    const username = String(req.body.username || "").trim();
    const robux = Number(req.body.robux);
    const paymentMethod = String(
      req.body.paymentMethod || "khqr"
    );

    if (!/^[a-zA-Z0-9_]{3,40}$/.test(username)) {
      return res.status(400).json({
        error: "Roblox Username មិនត្រឹមត្រូវ"
      });
    }

    if (!Number.isInteger(robux) || robux <= 0) {
      return res.status(400).json({
        error: "ចំនួន Robux មិនត្រឹមត្រូវ"
      });
    }

    if (!["khqr", "wallet"].includes(paymentMethod)) {
      return res.status(400).json({
        error: "របៀបបង់ប្រាក់មិនត្រឹមត្រូវ"
      });
    }

    const settings = await getSettings();

    const product = settings.publicPackages.find(
      p => Number(p.robux) === robux
    );

    if (!product) {
      return res.status(400).json({
        error: "រកមិនឃើញកញ្ចប់ Robux នេះទេ"
      });
    }

    const amount = money(product.price);

    const order = await transaction(async client => {
      let status = "awaiting_payment";

      if (paymentMethod === "wallet") {
        const user = await client.query(
          "SELECT balance FROM users WHERE id = $1 FOR UPDATE",
          [req.user.id]
        );

        if (
          !user.rows.length ||
          Number(user.rows[0].balance) < amount
        ) {
          throw new Error("សមតុល្យមិនគ្រប់គ្រាន់");
        }

        await client.query(
          "UPDATE users SET balance = balance - $1 WHERE id = $2",
          [amount, req.user.id]
        );

        status = "paid";
      }

      const inserted = await client.query(
        `INSERT INTO orders
         (user_id, username, robux, amount, status, payment_method)
         VALUES($1, $2, $3, $4, $5, $6)
         RETURNING *`,
        [
          req.user.id,
          username,
          robux,
          amount,
          status,
          paymentMethod
        ]
      );

      const row = inserted.rows[0];
      const invoice = "K" + String(row.id).padStart(5, "0");

      await client.query(
        "UPDATE orders SET invoice_no = $1 WHERE id = $2",
        [invoice, row.id]
      );

      return {
        ...row,
        invoice_no: invoice
      };
    });

    telegramText(
      `🛒 SAK STORE NEW ORDER\n` +
      `Invoice: ${order.invoice_no}\n` +
      `Customer: ${req.user.username}\n` +
      `Roblox: ${username}\n` +
      `Robux: ${robux}\n` +
      `Amount: $${amount.toFixed(2)}\n` +
      `Payment: ${paymentMethod.toUpperCase()}\n` +
      `Status: ${order.status}`
    );

    res.json({
      success: true,
      order: {
        id: order.invoice_no,
        invoice: order.invoice_no,
        username,
        robux,
        amount,
        paymentMethod,
        status: order.status
      }
    });
  } catch (error) {
    console.error("Create order error:", error);

    res.status(400).json({
      error: error.message
    });
  }
});

// CUSTOMER CONFIRMS KHQR PAYMENT
app.post("/api/orders/:invoice/paid", requireUser, async (req, res) => {
  try {
    const result = await pool.query(
      `UPDATE orders
       SET status = 'payment_submitted'
       WHERE invoice_no = $1
       AND user_id = $2
       AND payment_method = 'khqr'
       AND status = 'awaiting_payment'
       RETURNING *`,
      [req.params.invoice, req.user.id]
    );

    if (!result.rows.length) {
      return res.status(400).json({
        error: "រកមិនឃើញ Order ឬ Order នេះបានបញ្ជាក់រួចហើយ"
      });
    }

    const order = result.rows[0];

    telegramText(
      `🔔 KHQR PAYMENT REPORTED\n` +
      `Invoice: ${order.invoice_no}\n` +
      `Customer: ${req.user.username}\n` +
      `Roblox: ${order.username}\n` +
      `Robux: ${order.robux}\n` +
      `Amount: $${Number(order.amount).toFixed(2)}\n` +
      `សូមម្ចាស់ហាងពិនិត្យប្រាក់ដោយដៃ។`
    );

    res.json({
      success: true,
      status: order.status
    });
  } catch (error) {
    console.error("Payment confirmation error:", error);

    res.status(500).json({
      error: "មិនអាចបញ្ជាក់ការបង់ប្រាក់បានទេ"
    });
  }
});

// CUSTOMER ORDER HISTORY
app.get("/api/orders", requireUser, async (req, res) => {
  const result = await pool.query(
    `SELECT invoice_no AS id,
            username,
            robux,
            amount,
            status,
            payment_method,
            created_at
     FROM orders
     WHERE user_id = $1
     ORDER BY id DESC`,
    [req.user.id]
  );

  res.json({
    orders: result.rows
  });
});

// SINGLE ORDER
app.get("/api/orders/:invoice", requireUser, async (req, res) => {
  const result = await pool.query(
    `SELECT invoice_no AS id,
            username,
            robux,
            amount,
            status,
            payment_method,
            created_at
     FROM orders
     WHERE invoice_no = $1 AND user_id = $2`,
    [req.params.invoice, req.user.id]
  );

  if (!result.rows.length) {
    return res.status(404).json({
      error: "រកមិនឃើញ Order"
    });
  }

  res.json({
    order: result.rows[0]
  });
});

// RESELLER APPLICATION
app.post("/api/reseller/apply", async (req, res) => {
  try {
    const name = String(req.body.name || "").trim();
    const telegram = String(req.body.telegram || "").trim();
    const contact = String(req.body.contact || "").trim();

    if (!name || !telegram) {
      return res.status(400).json({
        error: "សូមបំពេញព័ត៌មានចាំបាច់"
      });
    }

    const result = await pool.query(
      `INSERT INTO reseller_applications(name, telegram, contact)
       VALUES($1, $2, $3)
       RETURNING id`,
      [name, telegram, contact]
    );

    telegramText(
      `🤝 NEW RESELLER APPLICATION\n` +
      `Name: ${name}\n` +
      `Telegram: ${telegram}\n` +
      `Contact: ${contact}`
    );

    res.json({
      success: true,
      message: "បានផ្ញើពាក្យសុំរួចហើយ។ សូមរង់ចាំម្ចាស់ហាងពិនិត្យ។",
      id: result.rows[0].id
    });
  } catch (error) {
    console.error("Reseller application error:", error);

    res.status(500).json({
      error: "មិនអាចផ្ញើពាក្យសុំបានទេ"
    });
  }
});

// ADMIN STATS
app.get("/api/admin/stats", requireAdmin, async (req, res) => {
  const [users, orders, sales, pending] = await Promise.all([
    pool.query("SELECT COUNT(*) FROM users"),
    pool.query("SELECT COUNT(*) FROM orders"),
    pool.query(
      `SELECT COALESCE(SUM(amount), 0) AS total
       FROM orders
       WHERE status IN ('paid', 'processing', 'completed')`
    ),
    pool.query(
      `SELECT COUNT(*) FROM orders
       WHERE status IN ('awaiting_payment', 'payment_submitted')`
    )
  ]);

  res.json({
    users: Number(users.rows[0].count),
    orders: Number(orders.rows[0].count),
    sales: Number(sales.rows[0].total),
    pending: Number(pending.rows[0].count)
  });
});

// ADMIN USERS
app.get("/api/admin/users", requireAdmin, async (req, res) => {
  const result = await pool.query(
    `SELECT id, username, balance, created_at
     FROM users
     ORDER BY id DESC`
  );

  res.json({
    users: result.rows
  });
});

// ADMIN CHANGE BALANCE
app.post("/api/admin/users/:id/balance", requireAdmin, async (req, res) => {
  const amount = Number(req.body.amount);

  if (!Number.isFinite(amount) || amount === 0) {
    return res.status(400).json({
      error: "ចំនួនប្រាក់មិនត្រឹមត្រូវ"
    });
  }

  const result = await pool.query(
    `UPDATE users
     SET balance = balance + $1
     WHERE id = $2
     RETURNING id, username, balance`,
    [amount, req.params.id]
  );

  if (!result.rows.length) {
    return res.status(404).json({
      error: "រកមិនឃើញគណនី"
    });
  }

  res.json({
    success: true,
    user: result.rows[0]
  });
});

// ADMIN ORDERS
app.get("/api/admin/orders", requireAdmin, async (req, res) => {
  const result = await pool.query(
    `SELECT o.*, u.username AS customer
     FROM orders o
     LEFT JOIN users u ON u.id = o.user_id
     ORDER BY o.id DESC`
  );

  res.json({
    orders: result.rows
  });
});

// ADMIN UPDATE ORDER STATUS
app.post("/api/admin/orders/:id/status", requireAdmin, async (req, res) => {
  const allowed = [
    "awaiting_payment",
    "payment_submitted",
    "paid",
    "processing",
    "completed",
    "rejected"
  ];

  const status = String(req.body.status || "");

  if (!allowed.includes(status)) {
    return res.status(400).json({
      error: "ស្ថានភាពមិនត្រឹមត្រូវ"
    });
  }

  const result = await pool.query(
    "UPDATE orders SET status = $1 WHERE id = $2 RETURNING *",
    [status, req.params.id]
  );

  if (!result.rows.length) {
    return res.status(404).json({
      error: "រកមិនឃើញ Order"
    });
  }

  res.json({
    success: true,
    order: result.rows[0]
  });
});

// ADMIN WALLET REQUESTS
app.get("/api/admin/wallet-requests", requireAdmin, async (req, res) => {
  const result = await pool.query(
    `SELECT w.*, u.username
     FROM wallet_requests w
     JOIN users u ON u.id = w.user_id
     ORDER BY w.id DESC`
  );

  res.json({
    requests: result.rows
  });
});

// ADMIN APPROVE / REJECT WALLET REQUEST
app.post("/api/admin/wallet-requests/:id/status", requireAdmin, async (req, res) => {
  try {
    const status = String(req.body.status || "");

    if (!["approved", "rejected"].includes(status)) {
      return res.status(400).json({
        error: "ស្ថានភាពមិនត្រឹមត្រូវ"
      });
    }

    const request = await transaction(async client => {
      const found = await client.query(
        "SELECT * FROM wallet_requests WHERE id = $1 FOR UPDATE",
        [req.params.id]
      );

      if (!found.rows.length) {
        throw new Error("រកមិនឃើញសំណើ");
      }

      const item = found.rows[0];

      if (item.status !== "pending") {
        throw new Error("សំណើនេះត្រូវបានដោះស្រាយរួចហើយ");
      }

      await client.query(
        "UPDATE wallet_requests SET status = $1 WHERE id = $2",
        [status, item.id]
      );

      if (item.type === "deposit" && status === "approved") {
        await client.query(
          "UPDATE users SET balance = balance + $1 WHERE id = $2",
          [item.amount, item.user_id]
        );
      }

      if (item.type === "withdraw" && status === "rejected") {
        await client.query(
          "UPDATE users SET balance = balance + $1 WHERE id = $2",
          [item.amount, item.user_id]
        );
      }

      return item;
    });

    res.json({
      success: true,
      request
    });
  } catch (error) {
    res.status(400).json({
      error: error.message
    });
  }
});

// ADMIN RESELLERS
app.get("/api/admin/resellers", requireAdmin, async (req, res) => {
  const result = await pool.query(
    "SELECT * FROM reseller_applications ORDER BY id DESC"
  );

  res.json({
    resellers: result.rows
  });
});

app.post("/api/admin/resellers/:id/status", requireAdmin, async (req, res) => {
  const status = String(req.body.status || "");

  if (!["approved", "rejected"].includes(status)) {
    return res.status(400).json({
      error: "ស្ថានភាពមិនត្រឹមត្រូវ"
    });
  }

  const result = await pool.query(
    `UPDATE reseller_applications
     SET status = $1
     WHERE id = $2
     RETURNING *`,
    [status, req.params.id]
  );

  if (!result.rows.length) {
    return res.status(404).json({
      error: "រកមិនឃើញពាក្យសុំ"
    });
  }

  res.json({
    success: true,
    reseller: result.rows[0]
  });
});

// ADMIN SETTINGS
app.get("/api/admin/settings", requireAdmin, async (req, res) => {
  try {
    res.json(await getSettings());
  } catch (error) {
    console.error("Admin settings error:", error);

    res.status(500).json({
      error: "មិនអាចទាញ Settings បានទេ"
    });
  }
});

app.post("/api/admin/settings", requireAdmin, async (req, res) => {
  try {
    const old = await getSettings();
    const updated = {
      ...old,
      ...req.body
    };

    await pool.query(
      `INSERT INTO site_settings(id, settings)
       VALUES(1, $1)
       ON CONFLICT(id)
       DO UPDATE SET settings = $1`,
      [JSON.stringify(updated)]
    );

    res.json({
      success: true
    });
  } catch (error) {
    console.error("Save settings error:", error);

    res.status(500).json({
      error: "មិនអាចរក្សាទុក Settings បានទេ"
    });
  }
});

// ADMIN SAVE IMAGE
app.post("/api/admin/image", requireAdmin, async (req, res) => {
  try {
    const { type, image } = req.body;

    if (!["qr", "logo", "background"].includes(type)) {
      return res.status(400).json({
        error: "ប្រភេទរូបភាពមិនត្រឹមត្រូវ"
      });
    }

    const match = String(image || "").match(
      /^data:image\/(jpeg|jpg|png|webp);base64,(.+)$/
    );

    if (!match) {
      return res.status(400).json({
        error: "រូបភាពមិនត្រឹមត្រូវ"
      });
    }

    const ext = match[1] === "jpeg" ? "jpg" : match[1];
    const folder = path.join(__dirname, "images");

    fs.mkdirSync(folder, {
      recursive: true
    });

    const filename = type === "qr"
      ? `payment-qr.${ext}`
      : `${type}.${ext}`;

    fs.writeFileSync(
      path.join(folder, filename),
      Buffer.from(match[2], "base64")
    );

    const settings = await getSettings();

    if (type === "qr") {
      settings.paymentQr = `/images/${filename}`;
    }

    if (type === "logo") {
      settings.logo = `/images/${filename}`;
    }

    if (type === "background") {
      settings.background = `/images/${filename}`;
    }

    await pool.query(
      `INSERT INTO site_settings(id, settings)
       VALUES(1, $1)
       ON CONFLICT(id)
       DO UPDATE SET settings = $1`,
      [JSON.stringify(settings)]
    );

    res.json({
      success: true,
      url: `/images/${filename}`
    });
  } catch (error) {
    console.error("Save image error:", error);

    res.status(500).json({
      error: "មិនអាចរក្សាទុករូបភាពបានទេ"
    });
  }
});

// ADMIN PAGE
app.get("/admin", (req, res) => {
  res.send(ADMIN_HTML);
});

const ADMIN_HTML = `<!DOCTYPE html>
<html lang="km">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>SAK STORE ADMIN</title>
<style>
body{margin:0;padding:20px;background:#071126;color:white;font-family:Arial}
main{max-width:1000px;margin:auto}
section{background:#10203b;padding:18px;border-radius:12px;margin:15px 0}
input,button,select{padding:11px;border-radius:8px;border:0;margin:5px}
input{background:#071126;color:white;border:1px solid #345}
button{background:#0879dc;color:white;font-weight:bold;cursor:pointer}
.card{background:#071126;border:1px solid #345;padding:12px;border-radius:10px;margin:10px 0;line-height:1.8}
small{color:#a9c1e4}
</style>
</head>
<body>
<main>
<h1>👑 SAK STORE OWNER</h1>

<section id="login">
<h3>ចូលប្រព័ន្ធម្ចាស់ហាង</h3>
<input id="password" type="password" placeholder="Admin Password">
<button onclick="login()">ចូល</button>
<p id="msg"></p>
</section>

<div id="dashboard" style="display:none">

<section>
<h2>📊 ស្ថិតិហាង</h2>
<div id="stats"></div>
<button onclick="refreshAll()">ធ្វើបច្ចុប្បន្នភាព</button>
</section>

<section>
<h2>🛒 ការកម្មង់</h2>
<div id="orders"></div>
</section>

<section>
<h2>💰 សំណើ Wallet</h2>
<div id="wallets"></div>
</section>

<section>
<h2>👥 គណនីអតិថិជន</h2>
<div id="users"></div>
</section>

<section>
<h2>🤝 សំណើ RESELLER</h2>
<div id="resellers"></div>
</section>

<section>
<h2>⚙️ កំណត់ Website</h2>
<label>ឈ្មោះហាង</label><br>
<input id="siteName"><br>
<label>Telegram Link</label><br>
<input id="telegramLink" style="width:90%"><br>
<label>Hero Text</label><br>
<input id="heroText" style="width:90%"><br>
<button onclick="saveSettings()">រក្សាទុក</button>
<p id="settingMsg"></p>
</section>

<section>
<h2>💵 កែតម្លៃកញ្ចប់សាធារណៈ</h2>
<textarea id="packages" rows="10" style="width:95%;background:#071126;color:white"></textarea><br>
<button onclick="savePackages()">រក្សាទុកតម្លៃ</button>
<p id="packageMsg"></p>
</section>

</div>
</main>

<script>
let pw = "";

async function call(url, options = {}) {
  const r = await fetch(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      "x-admin-password": pw,
      ...(options.headers || {})
    }
  });

  const d = await r.json().catch(() => ({}));

  if (!r.ok) throw Error(d.error || "មានបញ្ហា");

  return d;
}

async function login() {
  pw = document.getElementById("password").value;

  try {
    await call("/api/admin/stats");

    sessionStorage.setItem("sakAdmin", pw);

    document.getElementById("login").style.display = "none";
    document.getElementById("dashboard").style.display = "block";

    refreshAll();
  } catch (e) {
    document.getElementById("msg").textContent = e.message;
  }
}

async function refreshAll() {
  try {
    const [s, o, w, u, r] = await Promise.all([
      call("/api/admin/stats"),
      call("/api/admin/orders"),
      call("/api/admin/wallet-requests"),
      call("/api/admin/users"),
      call("/api/admin/resellers")
    ]);

    document.getElementById("stats").textContent =
      "អតិថិជន៖ " + s.users +
      " | Order៖ " + s.orders +
      " | សរុបការលក់៖ $" + Number(s.sales).toFixed(2) +
      " | កំពុងរង់ចាំ៖ " + s.pending;

    document.getElementById("orders").innerHTML =
      o.orders.map(x =>
        '<div class="card"><b>' + (x.invoice_no || "") + '</b><br>' +
        'អតិថិជន៖ ' + (x.customer || "") +
        '<br>Roblox៖ ' + x.username +
        '<br>' + x.robux + ' Robux | $' + Number(x.amount).toFixed(2) +
        '<br>បង់តាម៖ ' + x.payment_method + ' | ' + x.status +
        '<br><select id="st' + x.id + '">' +
        ['awaiting_payment','payment_submitted','paid','processing','completed','rejected'].map(v =>
          '<option ' + (v === x.status ? 'selected' : '') + '>' + v + '</option>'
        ).join('') +
        '</select><button onclick="orderStatus(' + x.id + ')">ប្ដូរស្ថានភាព</button></div>'
      ).join("") || "មិនទាន់មាន Order";

    document.getElementById("wallets").innerHTML =
      w.requests.map(x =>
        '<div class="card">#' + x.id +
        ' | ' + x.username +
        ' | ' + x.type +
        ' | $' + Number(x.amount).toFixed(2) +
        ' | ' + x.status +
        '<br>' + (x.note || '') +
        (x.status === "pending"
          ? '<br><button onclick="walletStatus(' + x.id + ',\\'approved\\')">អនុម័ត</button>' +
            '<button onclick="walletStatus(' + x.id + ',\\'rejected\\')">បដិសេធ</button>'
          : '') +
        '</div>'
      ).join("") || "មិនមានសំណើ";

    document.getElementById("users").innerHTML =
      u.users.map(x =>
        '<div class="card">' + x.username +
        ' | សមតុល្យ $' + Number(x.balance).toFixed(2) +
        '<br><input id="bal' + x.id + '" type="number" step="0.01" placeholder="ចំនួនប្រាក់ + ឬ -">' +
        '<button onclick="balance(' + x.id + ')">កែសមតុល្យ</button></div>'
      ).join("");

    document.getElementById("resellers").innerHTML =
      r.resellers.map(x =>
        '<div class="card">' + x.name +
        ' | ' + x.telegram +
        ' | ' + x.status +
        (x.status === "pending"
          ? '<br><button onclick="resellerStatus(' + x.id + ',\\'approved\\')">អនុម័ត</button>' +
            '<button onclick="resellerStatus(' + x.id + ',\\'rejected\\')">បដិសេធ</button>'
          : '') +
        '</div>'
      ).join("") || "មិនមានសំណើ";

    const settings = await call("/api/admin/settings");

    document.getElementById("siteName").value = settings.siteName || "";
    document.getElementById("telegramLink").value = settings.telegramLink || "";
    document.getElementById("heroText").value = settings.heroText || "";
    document.getElementById("packages").value =
      JSON.stringify(settings.publicPackages, null, 2);

  } catch (e) {
    alert(e.message);
  }
}

async function orderStatus(id) {
  await call("/api/admin/orders/" + id + "/status", {
    method: "POST",
    body: JSON.stringify({
      status: document.getElementById("st" + id).value
    })
  });

  refreshAll();
}

async function walletStatus(id, status) {
  await call("/api/admin/wallet-requests/" + id + "/status", {
    method: "POST",
    body: JSON.stringify({ status })
  });

  refreshAll();
}

async function resellerStatus(id, status) {
  await call("/api/admin/resellers/" + id + "/status", {
    method: "POST",
    body: JSON.stringify({ status })
  });

  refreshAll();
}

async function balance(id) {
  const amount = Number(document.getElementById("bal" + id).value);

  await call("/api/admin/users/" + id + "/balance", {
    method: "POST",
    body: JSON.stringify({ amount })
  });

  refreshAll();
}

async function saveSettings() {
  await call("/api/admin/settings", {
    method: "POST",
    body: JSON.stringify({
      siteName: document.getElementById("siteName").value,
      telegramLink: document.getElementById("telegramLink").value,
      heroText: document.getElementById("heroText").value
    })
  });

  document.getElementById("settingMsg").textContent = "បានរក្សាទុក!";
}

async function savePackages() {
  try {
    const publicPackages = JSON.parse(
      document.getElementById("packages").value
    );

    await call("/api/admin/settings", {
      method: "POST",
      body: JSON.stringify({ publicPackages })
    });

    document.getElementById("packageMsg").textContent = "បានរក្សាទុក!";
  } catch (e) {
    document.getElementById("packageMsg").textContent = e.message;
  }
}

pw = sessionStorage.getItem("sakAdmin") || "";

if (pw) login();
</script>
</body>
</html>`;

// START SERVER
const PORT = process.env.PORT || 3000;

initDatabase()
  .then(() => {
    app.listen(PORT, () => {
      console.log("SAK STORE running on port " + PORT);
    });
  })
  .catch(error => {
    console.error("Database initialization failed:", error);
    process.exit(1);
  });
