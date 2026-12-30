
const express = require("express");
const path = require("path");
const crypto = require("crypto");
const { Pool } = require("pg");

const app = express();

// Middleware
app.use(express.json({ limit: "1mb" }));
app.use(express.static(__dirname));

// Serve static images from images folder
app.use(
  "/images",
  express.static(path.join(__dirname, "images"))
);

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

const API_KEY = process.env.BUYSELLROBUX_API_KEY;
const API_URL = "https://buysellrobux.com/api/v1/robux";

// Default website settings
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

// Website pages
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/admin", (req, res) => {
  res.sendFile(path.join(__dirname, "admin.html"));
});

// Public settings
app.get("/api/settings", async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT settings FROM site_settings WHERE id = 1"
    );

    if (!result.rows.length) {
      return res.status(500).json({
        error: "Settings not found"
      });
    }

    const settings = result.rows[0].settings;

    res.json({
      siteName: settings.siteName,
      telegramLink: settings.telegramLink,
      heroText: settings.heroText,
      paymentQr: settings.paymentQr,
      publicPackages: settings.publicPackages
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({
      error: "Cannot load settings"
    });
  }
});

// Robux stock
app.get("/api/stock", async (req, res) => {
  try {
    if (!API_KEY) {
      return res.status(500).json({
        error: "API Key មិនទាន់កំណត់"
      });
    }

    const response = await fetch(API_URL, {
      headers: {
        Authorization: `Bearer ${API_KEY}`
      }
    });

    if (!response.ok) {
      return res.status(502).json({
        error: "BuySellRobux API error"
      });
    }

    res.json(await response.json());
  } catch (error) {
    console.error(error);
    res.status(502).json({
      error: "មិនអាចទាញ Stock បានទេ"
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

    const message =
      `📩 SAK STORE - Reseller Application\n\n` +
      `👤 Name: ${name}\n` +
      `📱 Telegram: ${telegram}\n` +
      `☎️ Contact: ${contact || "មិនបានបញ្ចូល"}\n` +
      `🆔 ID: ${result.rows[0].id}\n` +
      `⏳ Status: Pending`;

    if (
      process.env.TELEGRAM_BOT_TOKEN &&
      process.env.TELEGRAM_CHAT_ID
    ) {
      await fetch(
        `https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            chat_id: process.env.TELEGRAM_CHAT_ID,
            text: message
          })
        }
      );
    }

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
    res.status(500).json({
      error: "មានបញ្ហាក្នុងការចុះឈ្មោះ"
    });
  }
});

// Owner authentication
function isAdmin(req) {
  const expected = process.env.ADMIN_PASSWORD || "";
  const supplied = req.headers["x-admin-password"] || "";

  if (!expected || !supplied) return false;

  const a = Buffer.from(expected);
  const b = Buffer.from(supplied);

  return (
    a.length === b.length &&
    crypto.timingSafeEqual(a, b)
  );
}

// Get reseller applications
app.get("/api/admin/resellers", async (req, res) => {
  if (!isAdmin(req)) {
    return res.status(401).json({
      error: "Unauthorized"
    });
  }

  try {
    const result = await pool.query(
      `SELECT * FROM reseller_applications
       ORDER BY created_at DESC`
    );

    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({
      error: "Database error"
    });
  }
});

// Approve or reject reseller
app.patch("/api/admin/resellers/:id", async (req, res) => {
  if (!isAdmin(req)) {
    return res.status(401).json({
      error: "Unauthorized"
    });
  }

  const status = req.body.status;

  if (!["approved", "rejected"].includes(status)) {
    return res.status(400).json({
      error: "Invalid status"
    });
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
      return res.status(404).json({
        error: "Not found"
      });
    }

    res.json({
      ok: true,
      reseller: result.rows[0]
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({
      error: "Database error"
    });
  }
});

// Owner: get all settings
app.get("/api/admin/settings", async (req, res) => {
  if (!isAdmin(req)) {
    return res.status(401).json({
      error: "Unauthorized"
    });
  }

  try {
    const result = await pool.query(
      "SELECT settings FROM site_settings WHERE id = 1"
    );

    res.json(result.rows[0].settings);
  } catch (error) {
    console.error(error);
    res.status(500).json({
      error: "Cannot load settings"
    });
  }
});

// Owner: update settings
app.patch("/api/admin/settings", async (req, res) => {
  if (!isAdmin(req)) {
    return res.status(401).json({
      error: "Unauthorized"
    });
  }

  try {
    const allowed = [
      "siteName",
      "telegramLink",
      "heroText",
      "paymentQr",
      "publicPackages",
      "resellerPrices"
    ];

    const result = await pool.query(
      "SELECT settings FROM site_settings WHERE id = 1"
    );

    if (!result.rows.length) {
      return res.status(500).json({
        error: "Settings not found"
      });
    }

    const settings = result.rows[0].settings;

    for (const key of allowed) {
      if (req.body[key] !== undefined) {
        settings[key] = req.body[key];
      }
    }

    if (
      typeof settings.siteName !== "string" ||
      typeof settings.telegramLink !== "string" ||
      typeof settings.heroText !== "string" ||
      typeof settings.paymentQr !== "string"
    ) {
      return res.status(400).json({
        error: "Invalid settings"
      });
    }

    for (const key of ["publicPackages", "resellerPrices"]) {
      if (!Array.isArray(settings[key])) {
        return res.status(400).json({
          error: "Invalid price list"
        });
      }

      for (const item of settings[key]) {
        if (
          !Number.isInteger(Number(item.robux)) ||
          Number(item.robux) <= 0 ||
          !Number.isFinite(Number(item.price)) ||
          Number(item.price) <= 0
        ) {
          return res.status(400).json({
            error: "Invalid price"
          });
        }
      }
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
    res.status(500).json({
      error: "Cannot save settings"
    });
  }
});

// Start server and prepare database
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

  await pool.query(`
    CREATE TABLE IF NOT EXISTS site_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      settings JSONB NOT NULL
    )
  `);

  await pool.query(
    `INSERT INTO site_settings (id, settings)
     VALUES (1, $1::jsonb)
     ON CONFLICT (id) DO NOTHING`,
    [JSON.stringify(DEFAULT_SETTINGS)]
  );

  const PORT = process.env.PORT || 3000;

  app.listen(PORT, () => {
    console.log("SAK STORE is running");
  });
}

start().catch(error => {
  console.error("Startup error:", error);
  process.exit(1);
});
