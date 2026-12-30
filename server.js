
const express = require("express");
const cors = require("cors");

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static("public"));

const API_KEY = process.env.BUYSELLROBUX_API_KEY;
const API_URL = "https://buysellrobux.com/api/v1/robux";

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
      throw new Error("BuySellRobux API error");
    }

    const data = await response.json();
    res.json(data);
  } catch (error) {
    res.status(502).json({
      error: "មិនអាចទាញយក Stock បានទេ"
    });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log("SAK STORE Server running on " + PORT);
});
