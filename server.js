
const express = require("express");
const path = require("path");
const crypto = require("crypto");
const { Pool } = require("pg");

const app = express();
app.use(express.json());

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

const API_KEY = process.env.BUYSELLROBUX_API_KEY;
const API_URL = "https://buysellrobux.com/api/v1/robux";

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/admin", (req, res) => {
  res.sendFile(path.join(__dirname, "admin.html"));
});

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
    res.status(502).json({ error: "មិនអាចទាញ Stock បានទេ" });
  }
});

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
      `INSERT INTO reseller_applications (name, telegram, contact)
       VALUES ($1, $2, $3)
       RETURNING id`,
      [name, telegram, contact]
    );

    const message =
      `📩 SAK STORE - Reseller Application\n\n` +
      `👤 Name: ${name}\n` +
      `📱 Telegram: ${telegram}\n` +
      `☎️ Contact: ${contact || "មិនបានបញ្ចូល"}\n` +
      `🆔 ID: ${result.rows[0].id}\n` +
      `⏳ Status: Pending`;

    if (process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID) {
      await fetch(
        `https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chat_id: process.env.TELEGRAM_CHAT_ID,
            text: message
          })
        }
      );
    }

    res.json({ ok: true, message: "បានផ្ញើពាក្យស្នើសុំរួចរាល់!" });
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

function isAdmin(req) {
  const expected = process.env.ADMIN_PASSWORD || "";
  const supplied = req.headers["x-admin-password"] || "";

  if (!expected || !supplied) return false;

  const a = Buffer.from(expected);
  const b = Buffer.from(supplied);

  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

app.get("/api/admin/resellers", async (req, res) => {
  if (!isAdmin(req)) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  try {
    const result = await pool.query(
      "SELECT * FROM reseller_applications ORDER BY created_at DESC"
    );
    res.json(result.rows);
  } catch (error) {
    res.status(500).json({ error: "Database error" });
  }
});

app.patch("/api/admin/resellers/:id", async (req, res) => {
  if (!isAdmin(req)) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const status = req.body.status;

  if (!["approved", "rejected"].includes(status)) {
    return res.status(400).json({ error: "Invalid status" });
  }

  try {
    const result = await pool.query(
      "UPDATE reseller_applications SET status=$1 WHERE id=$2 RETURNING *",
      [status, req.params.id]
    );

    if (!result.rows.length) {
      return res.status(404).json({ error: "Not found" });
    }

    res.json({ ok: true, reseller: result.rows[0] });
  } catch (error) {
    res.status(500).json({ error: "Database error" });
  }
});

async function start() {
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

  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => console.log("SAK STORE is running"));
}

start().catch(error => {
  console.error("Startup error:", error);
  process.exit(1);
});
