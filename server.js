const express = require("express");
const path = require("path");
const crypto = require("crypto");
const fs = require("fs");
const { Pool } = require("pg");

const app = express();

app.disable("x-powered-by");
app.use(express.json({ limit: "8mb" }));

app.use("/images", express.static(path.join(__dirname, "images"), {
  maxAge: "7d",
  etag: true
}));

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL
    ? { rejectUnauthorized: false }
    : undefined,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
  keepAlive: true
});

pool.on("error", err => {
  console.error("PostgreSQL pool error:", err);
});

const API_KEY = process.env.BUYSELLROBUX_API_KEY;
const API_URL = "https://buysellrobux.com/api/v1/robux";
const BOT_USERNAME = "Alertsakstore_BOT";
const SITE_URL = "https://sak-store.onrender.com";

const DEFAULT_SETTINGS = {
  siteName: "SAK STORE",
  telegramLink: "https://t.me/ItUknowSakyzZ",
  heroText: "សូមស្វាគមន៍មកកាន់ SAK STORE",
  paymentQr: "/images/payment-qr.jpg",
  logo: "",
  background: "",
  heroImage: "",
  posterImage: "",
  posterTitle: "",
  posterText: "",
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

/* PERFORMANCE CACHE */
let settingsCache = null;
let settingsCacheTime = 0;
const SETTINGS_CACHE_MS = 5000;

let stockCache = null;
let stockCacheTime = 0;
const STOCK_CACHE_MS = 5000;

async function getSettings() {
  const now = Date.now();

  if (settingsCache && now - settingsCacheTime < SETTINGS_CACHE_MS) {
    return settingsCache;
  }

  const r = await pool.query(
    "SELECT settings FROM site_settings WHERE id=1"
  );

  settingsCache = {
    ...DEFAULT_SETTINGS,
    ...(r.rows[0]?.settings || {})
  };

  settingsCacheTime = now;
  return settingsCache;
}

function clearSettingsCache() {
  settingsCache = null;
  settingsCacheTime = 0;
}

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function makeToken() {
  return crypto.randomBytes(32).toString("hex");
}

function makeResellerCode() {
  return "SAK-RS-" + crypto.randomBytes(4).toString("hex").toUpperCase();
}

function money(value) {
  return Number(Number(value).toFixed(2));
}

async function sendTelegramToChat(chatId, message) {
  if (!process.env.TELEGRAM_BOT_TOKEN || !chatId) return false;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);

    try {
      const r = await fetch(
        `https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: chatId, text: message }),
          signal: controller.signal
        }
      );

      const data = await r.json();
      return Boolean(r.ok && data.ok);
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {
    console.error("Telegram send error:", e);
    return false;
  }
}

async function telegramText(message) {
  if (!process.env.TELEGRAM_CHAT_ID) return false;
  return sendTelegramToChat(process.env.TELEGRAM_CHAT_ID, message);
}

async function transaction(callback) {
  const c = await pool.connect();

  try {
    await c.query("BEGIN");
    const result = await callback(c);
    await c.query("COMMIT");
    return result;
  } catch (e) {
    try {
      await c.query("ROLLBACK");
    } catch (rollbackError) {
      console.error("Transaction rollback error:", rollbackError);
    }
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

async function findApprovedReseller(code) {
  const normalized = String(code || "").trim().toUpperCase();
  if (!normalized) return null;

  const r = await pool.query(
    `SELECT id,name,telegram,reseller_code
     FROM reseller_applications
     WHERE reseller_code=$1 AND status='approved'
     LIMIT 1`,
    [normalized]
  );

  return r.rows[0] || null;
}

/* WEBSITE */
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

/* TELEGRAM WEBHOOK */
app.post("/telegram/webhook", async (req, res) => {
  try {
    const secret = process.env.TELEGRAM_WEBHOOK_SECRET;

    if (!secret || req.headers["x-telegram-bot-api-secret-token"] !== secret) {
      return res.sendStatus(401);
    }

    const message = req.body?.message;
    const text = String(message?.text || "");
    const chatId = message?.chat?.id;

    if (!chatId || message?.chat?.type !== "private") {
      return res.sendStatus(200);
    }

    const match = text.match(/^\/start(?:@\w+)?\s+(\d+)_([a-f0-9]{64})$/i);

    if (!match) {
      if (text.startsWith("/start")) {
        await sendTelegramToChat(
          chatId,
          "សូមចុះឈ្មោះ Reseller នៅ Website SAK STORE ជាមុនសិន រួចចុចតំណភ្ជាប់ Telegram Bot ដែល Website ផ្ដល់ឱ្យ។"
        );
      }
      return res.sendStatus(200);
    }

    const applicationId = match[1];
    const linkToken = match[2];

    const result = await pool.query(
      `UPDATE reseller_applications
       SET telegram_chat_id=$1
       WHERE id=$2 AND telegram_link_hash=$3 AND status='pending'
       RETURNING id,name`,
      [String(chatId), applicationId, hashToken(linkToken)]
    );

    if (!result.rows.length) {
      await sendTelegramToChat(
        chatId,
        "តំណភ្ជាប់នេះមិនត្រឹមត្រូវ ឬបានប្រើរួចហើយ។ សូមដាក់ពាក្យសុំថ្មីនៅ Website SAK STORE។"
      );
      return res.sendStatus(200);
    }

    await sendTelegramToChat(
      chatId,
      "✅ បានភ្ជាប់ Telegram ជាមួយពាក្យសុំ Reseller របស់អ្នករួចរាល់!\n\nពេលម្ចាស់ហាងអនុម័ត កូដ Reseller នឹងផ្ញើមកទីនេះដោយស្វ័យប្រវត្តិ។"
    );

    await telegramText(
      `🔗 RESELLER TELEGRAM CONNECTED\nApplication ID: ${applicationId}\nName: ${result.rows[0].name}`
    );

    return res.sendStatus(200);
  } catch (e) {
    console.error("Webhook error:", e);
    return res.sendStatus(200);
  }
});

/* PUBLIC SETTINGS */
app.get("/api/settings", async (req, res) => {
  try {
    const s = await getSettings();

    res.set("Cache-Control", "public, max-age=5");

    res.json({
      siteName: s.siteName,
      telegramLink: s.telegramLink,
      heroText: s.heroText,
      paymentQr: s.paymentQr || "/images/payment-qr.jpg",
      logo: s.logo || "",
      background: s.background || "",
      heroImage: s.heroImage || "",
      posterImage: s.posterImage || "",
      posterTitle: s.posterTitle || "",
      posterText: s.posterText || "",
      publicPackages: s.publicPackages || []
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Cannot load settings" });
  }
});

/* RESELLER */
app.post("/api/reseller/verify", async (req, res) => {
  try {
    const code = String(req.body.code || "").trim().toUpperCase();

    if (!code) {
      return res.status(400).json({ error: "សូមបញ្ចូល RESELLER CODE" });
    }

    const reseller = await findApprovedReseller(code);

    if (!reseller) {
      return res.status(403).json({
        error: "RESELLER CODE មិនត្រឹមត្រូវ ឬមិនទាន់ត្រូវបានអនុម័តទេ"
      });
    }

    res.json({
      ok: true,
      message: "RESELLER CODE ត្រឹមត្រូវ",
      name: reseller.name
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "មិនអាចពិនិត្យកូដបានទេ" });
  }
});

app.get("/api/reseller/prices", async (req, res) => {
  try {
    const reseller = await findApprovedReseller(req.query.code);

    if (!reseller) {
      return res.status(403).json({
        error: "សូមបញ្ចូល RESELLER CODE ត្រឹមត្រូវជាមុនសិន"
      });
    }

    const s = await getSettings();
    res.json({ ok: true, prices: s.resellerPrices || [] });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Cannot load reseller prices" });
  }
});

app.get("/api/reseller/application/:id", async (req, res) => {
  try {
    const access = String(req.query.access || "");

    if (!access) {
      return res.status(401).json({ error: "Access token required" });
    }

    const r = await pool.query(
      `SELECT id,status,reseller_code,telegram_chat_id
       FROM reseller_applications
       WHERE id=$1 AND website_access_hash=$2`,
      [req.params.id, hashToken(access)]
    );

    if (!r.rows.length) {
      return res.status(404).json({
        error: "រកមិនឃើញពាក្យសុំ ឬ Token មិនត្រឹមត្រូវ"
      });
    }

    const row = r.rows[0];

    res.json({
      ok: true,
      status: row.status,
      telegramConnected: Boolean(row.telegram_chat_id),
      resellerCode: row.status === "approved" ? row.reseller_code : null
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Cannot check application" });
  }
});

/* ROBUX STOCK - CACHE 5 SECONDS */
app.get("/api/stock", async (req, res) => {
  try {
    const now = Date.now();

    if (stockCache && now - stockCacheTime < STOCK_CACHE_MS) {
      res.set("Cache-Control", "public, max-age=5");
      return res.json(stockCache);
    }

    if (!API_KEY) {
      return res.status(500).json({ error: "API Key មិនទាន់កំណត់" });
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);

    try {
      const r = await fetch(API_URL, {
        headers: { Authorization: `Bearer ${API_KEY}` },
        signal: controller.signal
      });

      if (!r.ok) {
        if (stockCache) return res.json(stockCache);

        return res.status(502).json({
          error: "BuySellRobux API error"
        });
      }

      const data = await r.json();

      stockCache = data;
      stockCacheTime = Date.now();

      res.set("Cache-Control", "public, max-age=5");
      return res.json(data);
    } finally {
      clearTimeout(timeout);
    }
  } catch (e) {
    console.error("Stock API error:", e);

    if (stockCache) return res.json(stockCache);

    return res.status(502).json({
      error: "មិនអាចទាញ Stock បានទេ"
    });
  }
});

/* ORDERS */
app.post("/api/orders", async (req, res) => {
  try {
    const username = String(req.body.username || "").trim();
    const robux = Number(req.body.robux);
    const resellerCode = String(req.body.resellerCode || "").trim().toUpperCase();

    if (!/^[a-zA-Z0-9_]{3,40}$/.test(username)) {
      return res.status(400).json({ error: "Roblox Username មិនត្រឹមត្រូវ" });
    }

    if (!Number.isInteger(robux) || robux <= 0) {
      return res.status(400).json({ error: "ចំនួន Robux មិនត្រឹមត្រូវ" });
    }

    const reseller = resellerCode
      ? await findApprovedReseller(resellerCode)
      : null;

    if (resellerCode && !reseller) {
      return res.status(403).json({
        error: "RESELLER CODE មិនត្រឹមត្រូវទេ។ សូមពិនិត្យម្ដងទៀត"
      });
    }

    const s = await getSettings();
    const isReseller = Boolean(reseller);
    const list = isReseller
      ? (s.resellerPrices || [])
      : (s.publicPackages || []);

    const product = list.find(x => Number(x.robux) === robux);

    if (!product) {
      return res.status(400).json({ error: "មិនមានកញ្ចប់ Robux នេះទេ" });
    }

    const amount = money(product.price);
    const accessToken = makeToken();

    const order = await transaction(async c => {
      const r = await c.query(
        `INSERT INTO orders
         (user_id,username,robux,amount,status,price_type,access_token_hash)
         VALUES(NULL,$1,$2,$3,'unpaid',$4,$5) RETURNING *`,
        [
          username,
          robux,
          amount,
          isReseller ? "reseller" : "public",
          hashToken(accessToken)
        ]
      );

      const row = r.rows[0];
      const invoice = "S" + String(row.id).padStart(5, "0");

      const updated = await c.query(
        "UPDATE orders SET invoice_no=$1 WHERE id=$2 RETURNING *",
        [invoice, row.id]
      );

      return updated.rows[0];
    });

    await telegramText(
      `🛒 NEW ORDER - SAK STORE\n⚠️ មិនទាន់ឃើញប្រាក់ចូលទេ\n` +
      `Invoice: ${order.invoice_no}\nRoblox: ${username}\nRobux: ${robux}\n` +
      `Price type: ${isReseller ? "RESELLER" : "PUBLIC"}\n` +
      `Amount: $${amount.toFixed(2)}\nសូមពិនិត្យប្រាក់ចូលដោយដៃ មុនផ្ញើ Robux។`
    );

    res.json({
      ok: true,
      accessToken,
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

app.get("/api/orders/:invoice", async (req, res) => {
  try {
    const accessToken = String(req.query.access || "");

    if (!accessToken) {
      return res.status(401).json({ error: "សូមប្រើ Order Access Token" });
    }

    const r = await pool.query(
      `SELECT invoice_no AS id,username,robux,amount,status,price_type,created_at
       FROM orders
       WHERE invoice_no=$1 AND access_token_hash=$2`,
      [req.params.invoice, hashToken(accessToken)]
    );

    if (!r.rows.length) {
      return res.status(404).json({
        error: "រកមិនឃើញ Order ឬ Access Token មិនត្រឹមត្រូវ"
      });
    }

    res.json({ order: r.rows[0] });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Cannot load invoice" });
  }
});

/* RESELLER APPLICATION */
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

    if (name.length > 80 || telegram.length > 100 || contact.length > 100) {
      return res.status(400).json({ error: "ព័ត៌មានវែងពេក" });
    }

    const accessToken = makeToken();
    const linkToken = makeToken();

    const result = await transaction(async c => {
      const old = await c.query(
        `SELECT * FROM reseller_applications
         WHERE LOWER(telegram)=LOWER($1)
         ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
        [telegram]
      );

      if (old.rows.length && old.rows[0].status === "approved") {
        const e = new Error("Telegram នេះត្រូវបានអនុម័តជា RESELLER រួចហើយ");
        e.status = 409;
        throw e;
      }

      if (old.rows.length) {
        const updated = await c.query(
          `UPDATE reseller_applications
           SET name=$1,telegram=$2,contact=$3,user_id=NULL,status='pending',
               reseller_code=NULL,website_access_hash=$4,telegram_link_hash=$5,
               telegram_chat_id=NULL,created_at=NOW()
           WHERE id=$6 RETURNING id`,
          [
            name,
            telegram,
            contact,
            hashToken(accessToken),
            hashToken(linkToken),
            old.rows[0].id
          ]
        );

        return updated.rows[0];
      }

      const inserted = await c.query(
        `INSERT INTO reseller_applications
         (user_id,name,telegram,contact,status,website_access_hash,telegram_link_hash)
         VALUES(NULL,$1,$2,$3,'pending',$4,$5) RETURNING id`,
        [
          name,
          telegram,
          contact,
          hashToken(accessToken),
          hashToken(linkToken)
        ]
      );

      return inserted.rows[0];
    });

    const botLink = `https://t.me/${BOT_USERNAME}?start=${result.id}_${linkToken}`;

    await telegramText(
      `📩 RESELLER APPLICATION\nName: ${name}\nTelegram: ${telegram}\n` +
      `Contact: ${contact}\nID: ${result.id}\nសូមចូល Admin ដើម្បីពិនិត្យពាក្យសុំ។`
    );

    res.json({
      ok: true,
      message: "បានផ្ញើពាក្យសុំ RESELLER រួចរាល់!",
      applicationId: String(result.id),
      accessToken,
      botLink
    });
  } catch (e) {
    res.status(e.status || 500).json({
      error: e.message || "មានបញ្ហាក្នុងការដាក់ពាក្យ"
    });
  }
});

/* LIVE CHAT - PUBLIC CUSTOMER */
function validChatToken(token) {
  return typeof token === "string" && /^[a-f0-9]{64}$/i.test(token);
}

app.post("/api/chat/start", async (req, res) => {
  try {
    const token = String(req.body.token || "");
    const name = String(req.body.name || "អតិថិជន").trim().slice(0, 80) || "អតិថិជន";

    if (!validChatToken(token)) {
      return res.status(400).json({ error: "Chat token មិនត្រឹមត្រូវ" });
    }

    const r = await pool.query(
      `INSERT INTO chat_conversations(visitor_token_hash,visitor_name)
       VALUES($1,$2)
       ON CONFLICT(visitor_token_hash)
       DO UPDATE SET visitor_name=EXCLUDED.visitor_name
       RETURNING id,visitor_name`,
      [hashToken(token), name]
    );

    res.json({
      ok: true,
      conversationId: String(r.rows[0].id),
      name: r.rows[0].visitor_name
    });
  } catch (e) {
    console.error("Chat start:", e);
    res.status(500).json({ error: "មិនអាចបើក Chat បានទេ" });
  }
});

app.get("/api/chat/messages", async (req, res) => {
  try {
    const token = String(req.query.token || "");

    if (!validChatToken(token)) {
      return res.status(400).json({ error: "Chat token មិនត្រឹមត្រូវ" });
    }

    const c = await pool.query(
      "SELECT id FROM chat_conversations WHERE visitor_token_hash=$1",
      [hashToken(token)]
    );

    if (!c.rows.length) {
      return res.json({ messages: [] });
    }

    const r = await pool.query(
      `SELECT id,sender,message,created_at
       FROM chat_messages
       WHERE conversation_id=$1
       ORDER BY id DESC LIMIT 200`,
      [c.rows[0].id]
    );

    res.json({ messages: r.rows.reverse() });
  } catch (e) {
    console.error("Chat messages:", e);
    res.status(500).json({ error: "មិនអាចទាញសារបានទេ" });
  }
});

app.post("/api/chat/messages", async (req, res) => {
  try {
    const token = String(req.body.token || "");
    const message = String(req.body.message || "").trim();

    if (!validChatToken(token)) {
      return res.status(400).json({ error: "Chat token មិនត្រឹមត្រូវ" });
    }

    if (!message || message.length > 1000) {
      return res.status(400).json({
        error: "សារត្រូវមានពី 1 ដល់ 1000 តួអក្សរ"
      });
    }

    const c = await pool.query(
      "SELECT id FROM chat_conversations WHERE visitor_token_hash=$1",
      [hashToken(token)]
    );

    if (!c.rows.length) {
      return res.status(404).json({ error: "រកមិនឃើញ Chat" });
    }

    const result = await transaction(async db => {
      const r = await db.query(
        `INSERT INTO chat_messages(conversation_id,sender,message)
         VALUES($1,'visitor',$2)
         RETURNING id,sender,message,created_at`,
        [c.rows[0].id, message]
      );

      await db.query(
        "UPDATE chat_conversations SET last_message_at=NOW() WHERE id=$1",
        [c.rows[0].id]
      );

      return r.rows[0];
    });

    res.json({ ok: true, message: result });
  } catch (e) {
    console.error("Chat send:", e);
    res.status(500).json({ error: "មិនអាចផ្ញើសារបានទេ" });
  }
});

/* LIVE CHAT - ADMIN */
app.get("/api/admin/chat/conversations", requireAdmin, async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT c.id,c.visitor_name,c.created_at,c.last_message_at,
        (SELECT message FROM chat_messages m
         WHERE m.conversation_id=c.id ORDER BY m.id DESC LIMIT 1) AS last_message,
        (SELECT sender FROM chat_messages m
         WHERE m.conversation_id=c.id ORDER BY m.id DESC LIMIT 1) AS last_sender,
        (SELECT COUNT(*) FROM chat_messages m
         WHERE m.conversation_id=c.id AND m.sender='visitor'
         AND m.read_by_owner=FALSE) AS unread
       FROM chat_conversations c
       ORDER BY c.last_message_at DESC LIMIT 200`
    );

    res.json(r.rows);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "មិនអាចទាញបញ្ជី Chat បានទេ" });
  }
});

app.get("/api/admin/chat/:id/messages", requireAdmin, async (req, res) => {
  try {
    const id = String(req.params.id);

    if (!/^\d+$/.test(id)) {
      return res.status(400).json({ error: "Chat ID មិនត្រឹមត្រូវ" });
    }

    await pool.query(
      `UPDATE chat_messages SET read_by_owner=TRUE
       WHERE conversation_id=$1 AND sender='visitor'`,
      [id]
    );

    const r = await pool.query(
      `SELECT id,sender,message,created_at
       FROM chat_messages
       WHERE conversation_id=$1
       ORDER BY id DESC LIMIT 200`,
      [id]
    );

    res.json({ messages: r.rows.reverse() });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "មិនអាចទាញសារ Chat បានទេ" });
  }
});

app.post("/api/admin/chat/:id/messages", requireAdmin, async (req, res) => {
  try {
    const id = String(req.params.id);
    const message = String(req.body.message || "").trim();

    if (!/^\d+$/.test(id)) {
      return res.status(400).json({ error: "Chat ID មិនត្រឹមត្រូវ" });
    }

    if (!message || message.length > 1000) {
      return res.status(400).json({
        error: "សារត្រូវមានពី 1 ដល់ 1000 តួអក្សរ"
      });
    }

    const result = await transaction(async db => {
      const exists = await db.query(
        "SELECT id FROM chat_conversations WHERE id=$1",
        [id]
      );

      if (!exists.rows.length) {
        const e = new Error("រកមិនឃើញ Chat នេះទេ");
        e.status = 404;
        throw e;
      }

      const r = await db.query(
        `INSERT INTO chat_messages(conversation_id,sender,message,read_by_owner)
         VALUES($1,'owner',$2,TRUE)
         RETURNING id,sender,message,created_at`,
        [id, message]
      );

      await db.query(
        "UPDATE chat_conversations SET last_message_at=NOW() WHERE id=$1",
        [id]
      );

      return r.rows[0];
    });

    res.json({ ok: true, message: result });
  } catch (e) {
    console.error(e);
    res.status(e.status || 500).json({
      error: e.message || "មិនអាចឆ្លើយតបបានទេ"
    });
  }
});

/* ADMIN STATISTICS */
app.get("/api/admin/stats", requireAdmin, async (req, res) => {
  try {
    const [users, orders, sales, pending, resellers] = await Promise.all([
      pool.query("SELECT COUNT(*) FROM users"),
      pool.query("SELECT COUNT(*) FROM orders"),
      pool.query("SELECT COALESCE(SUM(amount),0) AS total FROM orders WHERE status='completed'"),
      pool.query("SELECT COUNT(*) FROM orders WHERE status IN('unpaid','payment_submitted')"),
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
    console.error(e);
    res.status(500).json({ error: "Cannot load statistics" });
  }
});

app.get("/api/admin/users", requireAdmin, async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT id,username,balance,created_at,is_reseller
       FROM users ORDER BY created_at DESC LIMIT 500`
    );

    res.json(r.rows);
  } catch (e) {
    res.status(500).json({ error: "Cannot load users" });
  }
});

app.patch("/api/admin/users/:id/balance", requireAdmin, async (req, res) => {
  const amount = Number(req.body.amount);
  const action = req.body.action;

  if (
    !Number.isFinite(amount) ||
    amount <= 0 ||
    amount > 100000 ||
    !["add", "subtract"].includes(action)
  ) {
    return res.status(400).json({ error: "ចំនួនប្រាក់មិនត្រឹមត្រូវ" });
  }

  try {
    const r = await transaction(async c => {
      const u = await c.query(
        "SELECT id,balance FROM users WHERE id=$1 FOR UPDATE",
        [req.params.id]
      );

      if (!u.rows.length) {
        const e = new Error("រកមិនឃើញគណនី");
        e.status = 404;
        throw e;
      }

      const oldBalance = Number(u.rows[0].balance);
      const newBalance = action === "add"
        ? oldBalance + amount
        : oldBalance - amount;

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
      `👑 OWNER BALANCE UPDATE\nUser: ${r.username}\nAction: ${action}\nAmount: $${amount.toFixed(2)}`
    );

    res.json({ ok: true, user: r });
  } catch (e) {
    res.status(e.status || 500).json({
      error: e.message || "Cannot update balance"
    });
  }
});

app.get("/api/admin/orders", requireAdmin, async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT o.*,u.username AS customer
       FROM orders o
       LEFT JOIN users u ON u.id=o.user_id
       ORDER BY o.created_at DESC LIMIT 500`
    );

    res.json(r.rows);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Database error" });
  }
});

app.patch("/api/admin/orders/:id", requireAdmin, async (req, res) => {
  const allowed = [
    "unpaid",
    "payment_submitted",
    "paid",
    "processing",
    "completed",
    "rejected"
  ];

  const status = req.body.status;

  if (!allowed.includes(status)) {
    return res.status(400).json({ error: "Invalid status" });
  }

  try {
    const r = await transaction(async c => {
      const found = await c.query(
        "SELECT * FROM orders WHERE id=$1 FOR UPDATE",
        [req.params.id]
      );

      if (!found.rows.length) {
        const e = new Error("រកមិនឃើញ Order");
        e.status = 404;
        throw e;
      }

      const old = found.rows[0];

      if (
        ["processing", "completed"].includes(status) &&
        !["paid", "processing", "completed"].includes(old.status)
      ) {
        const e = new Error(
          "សូមកំណត់ថា បានបង់ប្រាក់ ជាមុនសិន បន្ទាប់ពីពិនិត្យប្រាក់ចូលពិតប្រាកដ"
        );
        e.status = 400;
        throw e;
      }

      const updated = await c.query(
        "UPDATE orders SET status=$1,updated_at=NOW() WHERE id=$2 RETURNING *",
        [status, req.params.id]
      );

      return updated.rows[0];
    });

    await telegramText(
      `📦 ORDER UPDATE\nInvoice: ${r.invoice_no}\nStatus: ${status}`
    );

    res.json({ ok: true, order: r });
  } catch (e) {
    res.status(e.status || 500).json({
      error: e.message || "Cannot update order"
    });
  }
});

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
      let code = row.reseller_code;

      if (status === "approved" && !code) {
        for (let i = 0; i < 10; i++) {
          const candidate = makeResellerCode();

          const exists = await c.query(
            "SELECT id FROM reseller_applications WHERE reseller_code=$1",
            [candidate]
          );

          if (!exists.rows.length) {
            code = candidate;
            break;
          }
        }

        if (!code) {
          throw new Error("មិនអាចបង្កើត RESELLER CODE បានទេ");
        }
      }

      if (status === "rejected") code = null;

      const updated = await c.query(
        `UPDATE reseller_applications
         SET status=$1,reseller_code=$2
         WHERE id=$3 RETURNING *`,
        [status, code, row.id]
      );

      if (row.user_id) {
        await c.query(
          "UPDATE users SET is_reseller=$1 WHERE id=$2",
          [status === "approved", row.user_id]
        );
      }

      return updated.rows[0];
    });

    let customerTelegramSent = false;

    if (status === "approved" && reseller.telegram_chat_id) {
      customerTelegramSent = await sendTelegramToChat(
        reseller.telegram_chat_id,
        `🎉 អបអរសាទរ! ពាក្យសុំ Reseller របស់អ្នកត្រូវបានអនុម័តហើយ!\n\n` +
        `SAK STORE RESELLER CODE:\n${reseller.reseller_code}\n\n` +
        `ចូល Website SAK STORE រួចបញ្ចូលកូដនេះ ដើម្បីប្រើតម្លៃ Reseller។`
      );
    }

    await telegramText(
      `🤝 RESELLER ${status.toUpperCase()}\nName: ${reseller.name}\nTelegram: ${reseller.telegram}\n` +
      (
        status === "approved"
          ? `RESELLER CODE: ${reseller.reseller_code}\nCustomer Bot Connected: ${reseller.telegram_chat_id ? "YES" : "NO"}\nCustomer Message Sent: ${customerTelegramSent ? "YES" : "NO"}`
          : "ពាក្យសុំត្រូវបានបដិសេធ ឬដកសិទ្ធិ Reseller។"
      )
    );

    res.json({
      ok: true,
      telegramConnected: Boolean(reseller.telegram_chat_id),
      telegramSent: customerTelegramSent,
      reseller: {
        id: reseller.id,
        name: reseller.name,
        telegram: reseller.telegram,
        status: reseller.status,
        reseller_code: reseller.reseller_code
      }
    });
  } catch (e) {
    console.error(e);
    res.status(e.status || 500).json({
      error: e.message || "Database error"
    });
  }
});

/* ADMIN SETTINGS */
app.get("/api/admin/settings", requireAdmin, async (req, res) => {
  try {
    res.json(await getSettings());
  } catch (e) {
    res.status(500).json({ error: "Cannot load settings" });
  }
});

function saveImage(data, filename) {
  if (!data) return null;

  const match = String(data).match(
    /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/
  );

  if (!match) {
    throw new Error("រូបភាពត្រូវជា PNG, JPG ឬ WEBP");
  }

  const buffer = Buffer.from(match[2], "base64");

  if (buffer.length > 4 * 1024 * 1024) {
    throw new Error("រូបភាពធំពេក។ អតិបរមា 4MB");
  }

  const ext = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp"
  }[match[1]];

  const folder = path.join(__dirname, "images");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, filename + "." + ext), buffer);

  return "/images/" + filename + "." + ext;
}

app.patch("/api/admin/settings", requireAdmin, async (req, res) => {
  try {
    const settings = await getSettings();

    for (const key of ["siteName", "telegramLink", "heroText"]) {
      if (req.body[key] !== undefined) {
        settings[key] = String(req.body[key]).slice(0, 500);
      }
    }

    if (req.body.posterTitle !== undefined) {
      settings.posterTitle = String(req.body.posterTitle).slice(0, 200);
    }

    if (req.body.posterText !== undefined) {
      settings.posterText = String(req.body.posterText).slice(0, 1000);
    }

    if (req.body.publicPackages !== undefined) {
      settings.publicPackages = req.body.publicPackages;
    }

    if (req.body.resellerPrices !== undefined) {
      settings.resellerPrices = req.body.resellerPrices;
    }

    for (const key of ["publicPackages", "resellerPrices"]) {
      if (!Array.isArray(settings[key]) || settings[key].length > 100) {
        return res.status(400).json({ error: "បញ្ជីតម្លៃមិនត្រឹមត្រូវ" });
      }

      const seen = new Set();

      for (const p of settings[key]) {
        const robux = Number(p.robux);
        const price = Number(p.price);

        if (
          !Number.isInteger(robux) ||
          robux <= 0 ||
          !Number.isFinite(price) ||
          price <= 0 ||
          price > 100000
        ) {
          return res.status(400).json({
            error: "តម្លៃ Robux មិនត្រឹមត្រូវ"
          });
        }

        if (seen.has(robux)) {
          return res.status(400).json({
            error: "មានកញ្ចប់ Robux ស្ទួនគ្នា"
          });
        }

        seen.add(robux);
      }
    }

    if (req.body.qrImage) {
      settings.paymentQr = saveImage(req.body.qrImage, "payment-qr");
    }

    if (req.body.logoImage) {
      settings.logo = saveImage(req.body.logoImage, "site-logo");
    }

    if (req.body.backgroundImage) {
      settings.background = saveImage(req.body.backgroundImage, "site-background");
    }

    if (req.body.heroImageImage) {
      settings.heroImage = saveImage(req.body.heroImageImage, "robux-sent");
    }

    if (req.body.posterImageImage) {
      settings.posterImage = saveImage(req.body.posterImageImage, "store-poster");
    }

    await pool.query(
      "UPDATE site_settings SET settings=$1::jsonb WHERE id=1",
      [JSON.stringify(settings)]
    );

    clearSettingsCache();

    res.json({
      ok: true,
      message: "រក្សាទុកការកំណត់បានជោគជ័យ!",
      settings: {
        siteName: settings.siteName,
        telegramLink: settings.telegramLink,
        heroText: settings.heroText,
        paymentQr: settings.paymentQr,
        logo: settings.logo,
        background: settings.background,
        heroImage: settings.heroImage,
        posterImage: settings.posterImage,
        posterTitle: settings.posterTitle,
        posterText: settings.posterText
      }
    });
  } catch (e) {
    console.error(e);
    res.status(400).json({
      error: e.message || "Cannot save settings"
    });
  }
});

/* ADMIN DASHBOARD */
const ADMIN_HTML = `<!DOCTYPE html>
<html lang="km">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>SAK STORE OWNER</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#050d1c;color:#f3f7ff;font-family:Arial}
main{max-width:1100px;margin:25px auto;padding:15px}
.box{background:#10213d;border:1px solid #29466f;border-radius:14px;padding:18px;margin:15px 0}
input,textarea{width:100%;padding:12px;border-radius:8px;border:1px solid #345;background:#071225;color:white;margin:7px 0}
textarea{min-height:140px}
button{padding:10px 13px;border:0;border-radius:8px;color:white;background:#0878db;cursor:pointer;margin:4px}
button:disabled{opacity:.5;cursor:not-allowed}
.ok{background:#087b50}.no{background:#a83245}
.muted{color:#aabbd5}.hidden{display:none!important}
.tabs{display:flex;flex-wrap:wrap;gap:5px}
.stat{display:inline-block;background:#071225;border:1px solid #29466f;padding:14px;border-radius:10px;margin:5px;min-width:130px}
.card{padding:14px;border:1px solid #29466f;border-radius:10px;margin:10px 0;line-height:1.8;overflow-wrap:anywhere}
img.preview{max-width:180px;max-height:180px;display:block;margin:10px 0;background:white;padding:5px;border-radius:8px}
h1{color:#29c7ff}
.chatLayout{display:grid;grid-template-columns:minmax(190px,.8fr) minmax(0,1.5fr);gap:12px}
.chatList{max-height:520px;overflow:auto}
.chatItem{padding:12px;border:1px solid #29466f;border-radius:9px;margin:7px 0;cursor:pointer;background:#071225}
.chatItem.active{border-color:#20c5ff}
.chatUnread{background:#d83c51;border-radius:20px;padding:3px 8px;font-size:11px}
.chatMessages{height:380px;overflow:auto;background:#071225;border:1px solid #29466f;border-radius:10px;padding:12px}
.chatBubble{max-width:85%;padding:10px 12px;border-radius:12px;margin:8px 0;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.5}
.chatBubble.visitor{background:#233b5d;margin-right:auto}
.chatBubble.owner{background:#0878a9;margin-left:auto}
.chatTime{font-size:10px;opacity:.7;margin-top:5px}
.chatSend{display:flex;gap:7px;align-items:end}
.chatSend textarea{min-height:55px;max-height:120px;margin:7px 0}
@media(max-width:650px){.chatLayout{grid-template-columns:1fr}.chatList{max-height:190px}.chatMessages{height:330px}}
</style>
</head>
<body><main>
<h1>👑 SAK STORE - OWNER</h1>
<p class="muted">ប្រព័ន្ធគ្រប់គ្រង Website</p>

<div class="box" id="loginBox">
<h2>ចូល OWNER</h2>
<input id="pass" type="password" placeholder="Admin Password">
<button onclick="login()">ចូលប្រព័ន្ធ</button>
<p id="loginMsg"></p>
</div>

<div id="dashboard" class="hidden">
<div class="box">
<button onclick="loadAll()">🔄 Refresh</button>
<button class="no" onclick="logout()">ចាកចេញ</button>
<div id="stats"></div>
</div>

<div class="box">
<h2>📋 មុខងារ OWNER</h2>
<div class="tabs">
<button onclick="tab('settings')">ការកំណត់ Website</button>
<button onclick="tab('packages')">តម្លៃ Robux</button>
<button onclick="tab('orders')">Order</button>
<button onclick="tab('users')">អតិថិជនចាស់</button>
<button onclick="tab('resellers')">RESELLER</button>
<button onclick="tab('livechat')">💬 Live Chat <span id="chatTabUnread"></span></button>
</div>
</div>

<div class="box" id="settings">
<h2>⚙️ កែព័ត៌មាន Website</h2>
<label>ឈ្មោះហាង</label><input id="siteName">
<label>Telegram Link</label><input id="telegramLink">
<label>អត្ថបទស្វាគមន៍</label><input id="heroText">

<hr>
<h3>🖼️ Poster / Banner ខាងលើ</h3>
<label>ចំណងជើង Poster</label>
<input id="posterTitle" placeholder="សរសេរចំណងជើង Poster">
<label>អត្ថបទ Poster</label>
<textarea id="posterText" placeholder="សរសេរអត្ថបទដែលចង់បង្ហាញលើ Poster"></textarea>
<label>រូបភាព Poster</label>
<img id="posterPreview" class="preview" alt="Poster Preview">
<input type="file" id="posterFile" accept="image/png,image/jpeg,image/webp">

<hr>
<h3>💰 រូប Robux Sent</h3>
<p class="muted">រូបនេះនឹងប្រើសម្រាប់បង្ហាញនៅផ្នែកខាងលើនៃ Website។</p>
<img id="heroPreview" class="preview" alt="Robux Sent Preview">
<input type="file" id="heroFile" accept="image/png,image/jpeg,image/webp">

<hr>
<h3>💳 QR បង់ប្រាក់</h3>
<img id="qrPreview" class="preview" alt="QR Preview">
<input type="file" id="qrFile" accept="image/png,image/jpeg,image/webp">

<label>Logo</label>
<img id="logoPreview" class="preview" alt="Logo Preview">
<input type="file" id="logoFile" accept="image/png,image/jpeg,image/webp">

<label>Background</label>
<img id="bgPreview" class="preview" alt="Background Preview">
<input type="file" id="bgFile" accept="image/png,image/jpeg,image/webp">

<button class="ok" onclick="saveSettings()">រក្សាទុកការកំណត់</button>
</div>

<div class="box hidden" id="packages">
<h2>💵 តម្លៃ Robux សាធារណៈ</h2>
<p class="muted">មួយជួរមួយកញ្ចប់៖ Robux,Price</p>
<textarea id="publicPackages"></textarea>
<h2>តម្លៃ RESELLER ឯកជន</h2>
<p class="muted">មិនបង្ហាញជាសាធារណៈទេ។ មួយជួរមួយកញ្ចប់៖ Robux,Price</p>
<textarea id="resellerPrices"></textarea>
<button class="ok" onclick="savePrices()">រក្សាទុកតម្លៃ</button>
</div>

<div class="box hidden" id="orders">
<h2>📦 ការកម្មង់ Robux</h2><div id="orderList"></div>
</div>

<div class="box hidden" id="users">
<h2>👥 គណនីអតិថិជនចាស់</h2><div id="userList"></div>
</div>

<div class="box hidden" id="resellers">
<h2>🤝 សំណើ RESELLER</h2><div id="resellerList"></div>
</div>

<div class="box hidden" id="livechat">
<h2>💬 Live Chat អតិថិជន</h2>
<p class="muted">ជ្រើសរើសអតិថិជនខាងឆ្វេង ដើម្បីមើលសារ និងឆ្លើយតប។</p>
<div class="chatLayout">
 <div>
  <button onclick="loadChatConversations()">🔄 Refresh Chat</button>
  <div id="chatConversationList" class="chatList"></div>
 </div>
 <div>
  <div id="chatCurrentName" class="muted">សូមជ្រើសរើស Chat មួយ</div>
  <div id="adminChatMessages" class="chatMessages"></div>
  <div class="chatSend">
   <textarea id="adminChatInput" maxlength="1000" placeholder="សរសេរឆ្លើយតប..." disabled></textarea>
   <button class="ok" id="adminChatSend" onclick="sendChatReply()" disabled>ផ្ញើ</button>
  </div>
 </div>
</div>
</div>
</div>
</main>

<script>
let key=sessionStorage.getItem("sakAdminPassword")||"";
let selectedChatId=null;
let selectedChatName="";
let chatPollTimer=null;
const $=id=>document.getElementById(id);

function esc(v){
 return String(v??"").replace(/[&<>"']/g,c=>({
 "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"
 }[c]));
}

async function call(url,method="GET",body){
 const r=await fetch(url,{
  method,
  headers:{"Content-Type":"application/json","x-admin-password":key},
  body:body?JSON.stringify(body):undefined
 });
 const d=await r.json().catch(()=>({}));
 if(!r.ok)throw Error(d.error||"មានបញ្ហា");
 return d;
}

async function login(){
 key=$("pass").value;
 if(!key)return;
 $("loginMsg").textContent="កំពុងពិនិត្យ...";
 try{
  await call("/api/admin/stats");
  sessionStorage.setItem("sakAdminPassword",key);
  show();
 }catch(e){$("loginMsg").textContent=e.message;}
}

function show(){
 $("loginBox").classList.add("hidden");
 $("dashboard").classList.remove("hidden");
 loadAll();
 startChatPolling();
}

function logout(){
 stopChatPolling();
 key="";
 sessionStorage.removeItem("sakAdminPassword");
 $("dashboard").classList.add("hidden");
 $("loginBox").classList.remove("hidden");
 $("pass").value="";
}

function tab(id){
 ["settings","packages","orders","users","resellers","livechat"].forEach(x=>{
  $(x).classList.toggle("hidden",x!==id);
 });
 if(id==="livechat")loadChatConversations();
}

async function loadAll(){
 try{
  await Promise.all([
   loadStats(),
   loadSettings(),
   loadOrders(),
   loadUsers(),
   loadResellers(),
   loadChatConversations()
  ]);
 }catch(e){
  alert(e.message);
  logout();
 }
}

async function loadStats(){
 const s=await call("/api/admin/stats");
 $("stats").innerHTML=
 '<div class="stat">អតិថិជនចាស់<br><b>'+s.users+'</b></div>'+
 '<div class="stat">Order<br><b>'+s.orders+'</b></div>'+
 '<div class="stat">លក់បាន<br><b>$'+Number(s.completedSales).toFixed(2)+'</b></div>'+
 '<div class="stat">រង់ចាំពិនិត្យប្រាក់<br><b>'+s.pendingOrders+'</b></div>'+
 '<div class="stat">Reseller<br><b>'+s.resellers+'</b></div>';
}

async function loadSettings(){
 const s=await call("/api/admin/settings");
 $("siteName").value=s.siteName||"";
 $("telegramLink").value=s.telegramLink||"";
 $("heroText").value=s.heroText||"";
 $("posterTitle").value=s.posterTitle||"";
 $("posterText").value=s.posterText||"";
 $("posterPreview").src=s.posterImage||"";
 $("heroPreview").src=s.heroImage||"";
 $("qrPreview").src=s.paymentQr||"/images/payment-qr.jpg";
 $("logoPreview").src=s.logo||"";
 $("bgPreview").src=s.background||"";
 $("publicPackages").value=(s.publicPackages||[]).map(x=>x.robux+","+x.price).join("\\n");
 $("resellerPrices").value=(s.resellerPrices||[]).map(x=>x.robux+","+x.price).join("\\n");
}

function readPackages(id){
 return $(id).value.split("\\n").map(x=>x.trim()).filter(Boolean).map(line=>{
  const p=line.split(",");
  if(p.length!==2)throw Error("សូមប្រើទម្រង់ Robux,Price");
  return {robux:Number(p[0]),price:Number(p[1])};
 });
}

async function imageData(id){
 const file=$(id).files[0];
 if(!file)return undefined;
 if(file.size>4*1024*1024)throw Error("រូបភាពធំពេក។ អតិបរមា 4MB");
 return await new Promise((resolve,reject)=>{
  const reader=new FileReader();
  reader.onload=()=>resolve(reader.result);
  reader.onerror=()=>reject(Error("មិនអាចអានរូបភាពបាន"));
  reader.readAsDataURL(file);
 });
}

async function saveSettings(){
 try{
  const body={
   siteName:$("siteName").value,
   telegramLink:$("telegramLink").value,
   heroText:$("heroText").value,
   posterTitle:$("posterTitle").value,
   posterText:$("posterText").value
  };

  const qr=await imageData("qrFile");
  const logo=await imageData("logoFile");
  const bg=await imageData("bgFile");
  const poster=await imageData("posterFile");
  const hero=await imageData("heroFile");

  if(qr)body.qrImage=qr;
  if(logo)body.logoImage=logo;
  if(bg)body.backgroundImage=bg;
  if(poster)body.posterImageImage=poster;
  if(hero)body.heroImageImage=hero;

  await call("/api/admin/settings","PATCH",body);
  alert("រក្សាទុកបានជោគជ័យ!");

  $("posterFile").value="";
  $("heroFile").value="";
  $("qrFile").value="";
  $("logoFile").value="";
  $("bgFile").value="";

  loadSettings();
 }catch(e){
  alert(e.message);
 }
}

async function savePrices(){
 try{
  await call("/api/admin/settings","PATCH",{
   publicPackages:readPackages("publicPackages"),
   resellerPrices:readPackages("resellerPrices")
  });
  alert("រក្សាទុកតម្លៃបានជោគជ័យ!");
 }catch(e){
  alert(e.message);
 }
}

async function loadOrders(){
 const rows=await call("/api/admin/orders");

 $("orderList").innerHTML=rows.length?rows.map(x=>
  '<div class="card">'+
  '<b>លេខ៖</b> '+esc(x.invoice_no)+'<br>'+
  '<b>Roblox៖</b> '+esc(x.username)+'<br>'+
  '<b>Robux៖</b> '+esc(x.robux)+'<br>'+
  '<b>តម្លៃ៖</b> $'+Number(x.amount).toFixed(2)+' '+
  (x.price_type==="reseller"?"<b>RESELLER</b>":"")+'<br>'+
  '<b>ស្ថានភាព៖</b> '+esc(x.status==='unpaid'?'មិនទាន់ឃើញប្រាក់ចូលទេ':x.status)+'<br>'+
  '<button onclick="setOrder('+x.id+',\\'paid\\')">បានបង់ប្រាក់</button>'+
  '<button onclick="setOrder('+x.id+',\\'unpaid\\')">មិនទាន់ឃើញប្រាក់</button>'+
  '<button onclick="setOrder('+x.id+',\\'processing\\')">កំពុងផ្ញើ</button>'+
  '<button class="ok" onclick="setOrder('+x.id+',\\'completed\\')">បានផ្ញើរួច</button>'+
  '<button class="no" onclick="setOrder('+x.id+',\\'rejected\\')">បដិសេធ</button>'+
  '</div>'
 ).join(""):"មិនមាន Order ទេ";
}

async function setOrder(id,status){
 if(status==="paid"&&!confirm("តើអ្នកបានពិនិត្យប្រាក់ចូលពិតប្រាកដហើយឬនៅ?"))return;

 try{
  await call("/api/admin/orders/"+id,"PATCH",{status});
  await loadOrders();
  await loadStats();
  alert("បានកែស្ថានភាព Order!");
 }catch(e){
  alert(e.message);
 }
}

async function loadUsers(){
 const rows=await call("/api/admin/users");

 $("userList").innerHTML=rows.length?rows.map(x=>
  '<div class="card"><b>គណនី៖</b> '+esc(x.username)+'<br>'+
  '<b>ID៖</b> '+esc(x.id)+'<br>'+
  '<b>សមតុល្យ៖</b> $'+Number(x.balance).toFixed(2)+'</div>'
 ).join(""):"មិនមានគណនីចាស់ទេ";
}

async function loadResellers(){
 const rows=await call("/api/admin/resellers");

 $("resellerList").innerHTML=rows.length?rows.map(x=>
  '<div class="card">'+
  '<b>លេខពាក្យសុំ៖</b> '+esc(x.id)+'<br>'+
  '<b>ឈ្មោះ៖</b> '+esc(x.name)+'<br>'+
  '<b>Telegram៖</b> '+esc(x.telegram)+'<br>'+
  '<b>ទំនាក់ទំនង៖</b> '+esc(x.contact||"")+'<br>'+
  '<b>Bot៖</b> '+(x.telegram_chat_id?'<span style="color:#70f4bd">បានភ្ជាប់ ✓</span>':'<span style="color:#ffd36a">មិនទាន់ភ្ជាប់</span>')+'<br>'+
  '<b>ស្ថានភាព៖</b> '+esc(x.status)+'<br>'+
  (x.status==="approved"&&x.reseller_code?
   '<b>RESELLER CODE៖</b> '+esc(x.reseller_code)+'<br>'+
   '<button onclick="copyCode(\\''+esc(x.reseller_code)+'\\')">ចម្លងកូដ</button>'+
   '<button class="no" onclick="reviewReseller('+x.id+',\\'rejected\\')">ដកសិទ្ធិ RESELLER</button>':'')+
  (x.status==="pending"?
   '<br><button class="ok" onclick="reviewReseller('+x.id+',\\'approved\\')">អនុម័ត</button>'+
   '<button class="no" onclick="reviewReseller('+x.id+',\\'rejected\\')">បដិសេធ</button>':'')+
  '</div>'
 ).join(""):"មិនមានពាក្យសុំទេ";
}

async function copyCode(code){
 try{
  await navigator.clipboard.writeText(code);
  alert("បានចម្លង RESELLER CODE៖ "+code);
 }catch(e){
  prompt("សូម Copy កូដនេះ",code);
 }
}

async function reviewReseller(id,status){
 const message=status==="approved"
  ?"អនុម័តអ្នកនេះជា RESELLER មែនទេ?"
  :"តើអ្នកប្រាកដថាចង់ដកសិទ្ធិ ឬបដិសេធ Reseller នេះមែនទេ? កូដចាស់នឹងប្រើលែងបាន។";

 if(!confirm(message))return;

 try{
  const result=await call("/api/admin/resellers/"+id,"PATCH",{status});
  await loadResellers();
  await loadStats();

  if(status==="approved"){
   let msg="អនុម័តបានជោគជ័យ!\\nRESELLER CODE៖ "+result.reseller.reseller_code;

   if(result.telegramSent){
    msg+="\\n\\nបានផ្ញើកូដទៅ Telegram Bot រួចរាល់!";
   }else if(!result.telegramConnected){
    msg+="\\n\\nអតិថិជនមិនទាន់ភ្ជាប់ Bot ទេ។ កូដនៅតែបង្ហាញក្នុង Website របស់គាត់។";
   }else{
    msg+="\\n\\nមិនអាចផ្ញើសារទៅ Bot បានទេ។ សូមពិនិត្យ Bot Token។";
   }

   alert(msg);
  }else{
   alert("បានដកសិទ្ធិ ឬបដិសេធ Reseller ជោគជ័យហើយ! កូដចាស់ប្រើលែងបាន។");
  }
 }catch(e){
  alert(e.message);
 }
}

/* ADMIN LIVE CHAT */
function chatTime(v){
 try{
  return new Date(v).toLocaleString("km-KH",{
   hour:"2-digit",
   minute:"2-digit",
   day:"2-digit",
   month:"2-digit"
  });
 }catch(e){
  return "";
 }
}

async function loadChatConversations(){
 if(!key)return;

 try{
  const rows=await call("/api/admin/chat/conversations");
  const unread=rows.reduce((n,x)=>n+Number(x.unread||0),0);

  $("chatTabUnread").textContent=unread?"("+unread+")":"";

  $("chatConversationList").innerHTML=rows.length?rows.map(x=>
   '<div class="chatItem '+(String(x.id)===String(selectedChatId)?"active":"")+'" onclick="openChat('+Number(x.id)+',\\''+esc(x.visitor_name).replace(/\\\\/g,"\\\\\\\\").replace(/'/g,"\\\\'")+'\\')">'+
   '<b>'+esc(x.visitor_name)+'</b> '+
   (Number(x.unread)>0?'<span class="chatUnread">'+Number(x.unread)+' ថ្មី</span>':'')+
   '<br><small class="muted">'+esc(x.last_message||"មិនទាន់មានសារ")+'</small>'+
   '<br><small class="muted">'+chatTime(x.last_message_at)+'</small>'+
   '</div>'
  ).join(""):"មិនទាន់មានសារពីអតិថិជនទេ។";

  if(selectedChatId){
   const still=rows.find(x=>String(x.id)===String(selectedChatId));

   if(!still){
    selectedChatId=null;
    $("chatCurrentName").textContent="សូមជ្រើសរើស Chat មួយ";
    $("adminChatMessages").innerHTML="";
    $("adminChatInput").disabled=true;
    $("adminChatSend").disabled=true;
   }
  }
 }catch(e){
  console.error(e);
 }
}

async function openChat(id,name){
 selectedChatId=String(id);
 selectedChatName=name;
 $("chatCurrentName").textContent="💬 កំពុងឆាតជាមួយ៖ "+name;
 $("adminChatInput").disabled=false;
 $("adminChatSend").disabled=false;
 await loadChatMessages();
 await loadChatConversations();
}

async function loadChatMessages(){
 if(!selectedChatId)return;

 try{
  const box=$("adminChatMessages");
  const nearBottom=box.scrollHeight-box.scrollTop-box.clientHeight<80;

  const d=await call(
   "/api/admin/chat/"+encodeURIComponent(selectedChatId)+"/messages"
  );

  box.innerHTML=(d.messages||[]).map(m=>
   '<div class="chatBubble '+(m.sender==="owner"?"owner":"visitor")+'">'+
   esc(m.message)+
   '<div class="chatTime">'+
   (m.sender==="owner"?"អ្នក":"អតិថិជន")+" · "+chatTime(m.created_at)+
   '</div></div>'
  ).join("");

  if(nearBottom)box.scrollTop=box.scrollHeight;
 }catch(e){
  console.error(e);
 }
}

async function sendChatReply(){
 const message=$("adminChatInput").value.trim();

 if(!selectedChatId||!message)return;

 $("adminChatSend").disabled=true;

 try{
  await call(
   "/api/admin/chat/"+encodeURIComponent(selectedChatId)+"/messages",
   "POST",
   {message}
  );

  $("adminChatInput").value="";
  await loadChatMessages();
  await loadChatConversations();
 }catch(e){
  alert(e.message);
 }finally{
  $("adminChatSend").disabled=false;
 }
}

$("adminChatInput").addEventListener("keydown",e=>{
 if(e.key==="Enter"&&!e.shiftKey){
  e.preventDefault();
  sendChatReply();
 }
});

function startChatPolling(){
 stopChatPolling();

 chatPollTimer=setInterval(()=>{
  loadChatConversations();
  if(selectedChatId)loadChatMessages();
 },3000);
}

function stopChatPolling(){
 if(chatPollTimer)clearInterval(chatPollTimer);
 chatPollTimer=null;
}

if(key){
 call("/api/admin/stats").then(show).catch(logout);
}
</script>
</body>
</html>`;

app.get("/admin", (req, res) => {
  res.type("html").send(ADMIN_HTML);
});

/* TELEGRAM WEBHOOK SETUP */
async function setupTelegramWebhook() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;

  if (!token || !secret) {
    console.log("Telegram webhook skipped: missing bot token or webhook secret.");
    return;
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);

    try {
      const r = await fetch(
        `https://api.telegram.org/bot${token}/setWebhook`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            url: SITE_URL + "/telegram/webhook",
            secret_token: secret,
            allowed_updates: ["message"]
          }),
          signal: controller.signal
        }
      );

      const data = await r.json();
      console.log("Telegram webhook:", data.description || data.ok);
    } finally {
      clearTimeout(timeout);
    }
  } catch (e) {
    console.error("Cannot set Telegram webhook:", e);
  }
}

/* DATABASE + SERVER STARTUP */
async function start() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS site_settings(
      id INTEGER PRIMARY KEY CHECK(id=1),
      settings JSONB NOT NULL
    )
  `);

  await pool.query(
    `INSERT INTO site_settings(id,settings)
     VALUES(1,$1::jsonb)
     ON CONFLICT(id) DO NOTHING`,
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
      user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
      name VARCHAR(80) NOT NULL,
      telegram VARCHAR(100) UNIQUE NOT NULL,
      contact VARCHAR(100),
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      reseller_code VARCHAR(40),
      website_access_hash TEXT,
      telegram_link_hash TEXT,
      telegram_chat_id TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  await pool.query(`
    ALTER TABLE reseller_applications
    ADD COLUMN IF NOT EXISTS reseller_code VARCHAR(40)
  `);

  await pool.query(`
    ALTER TABLE reseller_applications
    ADD COLUMN IF NOT EXISTS website_access_hash TEXT
  `);

  await pool.query(`
    ALTER TABLE reseller_applications
    ADD COLUMN IF NOT EXISTS telegram_link_hash TEXT
  `);

  await pool.query(`
    ALTER TABLE reseller_applications
    ADD COLUMN IF NOT EXISTS telegram_chat_id TEXT
  `);

  await pool.query(`
    ALTER TABLE reseller_applications
    ALTER COLUMN user_id DROP NOT NULL
  `);

  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS reseller_applications_code_uq
    ON reseller_applications(reseller_code)
    WHERE reseller_code IS NOT NULL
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
      user_id BIGINT REFERENCES users(id),
      username VARCHAR(40) NOT NULL,
      robux INTEGER NOT NULL,
      amount NUMERIC(12,2) NOT NULL,
      status VARCHAR(30) NOT NULL DEFAULT 'unpaid',
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW(),
      price_type VARCHAR(20) NOT NULL DEFAULT 'public',
      access_token_hash TEXT
    )
  `);

  await pool.query(`
    ALTER TABLE orders
    ALTER COLUMN user_id DROP NOT NULL
  `);

  await pool.query(`
    ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS price_type VARCHAR(20) NOT NULL DEFAULT 'public'
  `);

  await pool.query(`
    ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS access_token_hash TEXT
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

  /* LIVE CHAT TABLES */
  await pool.query(`
    CREATE TABLE IF NOT EXISTS chat_conversations(
      id BIGSERIAL PRIMARY KEY,
      visitor_token_hash TEXT UNIQUE NOT NULL,
      visitor_name VARCHAR(80) NOT NULL DEFAULT 'អតិថិជន',
      created_at TIMESTAMPTZ DEFAULT NOW(),
      last_message_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS chat_messages(
      id BIGSERIAL PRIMARY KEY,
      conversation_id BIGINT NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
      sender VARCHAR(10) NOT NULL CHECK(sender IN('visitor','owner')),
      message TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      read_by_owner BOOLEAN NOT NULL DEFAULT FALSE
    )
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS chat_messages_conversation_idx
    ON chat_messages(conversation_id,id)
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS chat_conversations_last_message_idx
    ON chat_conversations(last_message_at DESC)
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS orders_user_idx
    ON orders(user_id,created_at DESC)
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS wallet_requests_user_idx
    ON wallet_requests(user_id,created_at DESC)
  `);

  await pool.query(`
    UPDATE orders
    SET invoice_no='K'||LPAD(id::text,5,'0')
    WHERE invoice_no IS NULL
  `);

  const port = process.env.PORT || 3000;

  app.listen(port, () => {
    console.log("SAK STORE running on port " + port);
    setupTelegramWebhook();
  });
}

start().catch(e => {
  console.error("Startup error:", e);
  process.exit(1);
});
