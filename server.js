
const express = require("express");
const path = require("path");

const app = express();
app.use(express.json());

const API_KEY = process.env.BUYSELLROBUX_API_KEY;
const API_URL = "https://buysellrobux.com/api/v1/robux";

// បង្ហាញទំព័រ SAK STORE
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

// ទាញ Stock ពី BuySellRobux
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

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log("SAK STORE is running"));
