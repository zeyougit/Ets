
// ktmb_scraper.js

import puppeteer from "puppeteer";

// Telegram configuration
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = process.env.TELEGRAM_CHAT_ID;

// KTMB route
const FROM_STATION = "20400"; // Kajang
const TO_STATION = "36000";   // Kulai

// Travel date
const TARGET_YEAR = "2026";
const TARGET_MONTH_IDX = "11"; // 0 = January, 1 = February
const TARGET_DAY = "27";

// Seat thresholds
const THRESHOLDS = {
  gold: 2,
  platinum: 4,
};

function getThreshold(trainName) {
  const normalized = trainName.toLowerCase();

  if (normalized.includes("platinum")) return THRESHOLDS.platinum;
  if (normalized.includes("gold")) return THRESHOLDS.gold;

  return null;
}

// Send Telegram notification
async function sendTelegram(message) {
  try {
    const url = `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`;

    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: CHAT_ID,
        text: message,
      }),
    });

    const result = await res.json();

    if (!res.ok || !result.ok) {
      console.error("❌ Telegram API error:", result);
      return;
    }

    console.log("📨 Telegram message sent successfully.");

  } catch (err) {
    console.error("❌ Failed to send Telegram message:", err);
  }
}

(async () => {
  console.log("🚆 Starting KTMB scraper...");

  const browser = await puppeteer.launch({
    headless: "new",
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });

  try {
    const page = await browser.newPage();

    // Open KTMB
    await page.goto("https://online.ktmb.com.my/Trip", {
      waitUntil: "networkidle2",
    });

    // Select origin & destination
    await page.waitForSelector("#FromStationId");

    await page.select("#FromStationId", FROM_STATION);
    await page.select("#ToStationId", TO_STATION);

    // Open date picker
    await page.waitForSelector("#OnwardDate");
    await page.click("#OnwardDate");

    // Wait for calendar
    await page.waitForSelector(".lightpick");

    // Select year
    await page.waitForSelector(".lightpick__select-years");
    await page.select(".lightpick__select-years", TARGET_YEAR);

    // Select month
    await page.waitForSelector(".lightpick__select-months");
    await page.select(".lightpick__select-months", TARGET_MONTH_IDX);

    // Select day
    const daySelector =
      ".lightpick__day.is-available:not(.is-previous-month):not(.is-next-month)";

    await page.waitForSelector(daySelector);

    const days = await page.$$(daySelector);
    let dateSelected = false;

    for (const day of days) {
      const text = await page.evaluate(
        el => el.textContent,
        day
      );

      if (text.trim() === String(TARGET_DAY)) {
        await day.click();
        dateSelected = true;
        break;
      }
    }

    if (!dateSelected) {
      throw new Error(`Date ${TARGET_DAY} not found.`);
    }

    // Confirm date
    await page.waitForSelector(".picker-btn");
    await page.click(".picker-btn");

    // Scroll to top
    await page.evaluate(() => {
      window.scrollTo({ top: 0, behavior: "auto" });
    });

    await new Promise(resolve => setTimeout(resolve, 300));

    // Search
    await page.waitForSelector("#btnSubmit", {
      visible: true,
    });

    await page.click("#btnSubmit");

    // Wait for results
    await page.waitForSelector(".depart-trips tr", {
      timeout: 60000,
    });

    // Extract train information
    const trains = await page.evaluate(() => {
      const rows = document.querySelectorAll(".depart-trips tr");

      return Array.from(rows).map(row => {
        const cells = row.querySelectorAll("td");

        return {
          train: cells[0]?.innerText.trim() || "",
          departure: cells[1]?.innerText.trim() || "",
          arrival: cells[2]?.innerText.trim() || "",
          duration: cells[3]?.innerText.replace(/\s+/g, " ").trim() || "",
          seats: cells[4]?.childNodes[1]?.nodeValue?.trim() || "",
          fare: cells[5]?.innerText.trim() || "",
        };
      });
    });

    console.log("📌 Scraped trains:", trains);

    // Filter trains
    const alerts = [];

    for (const train of trains) {
      const seatsNum = parseInt(
        train.seats.replace(/\D/g, ""),
        10
      );

      const minSeats = getThreshold(train.train);

      if (minSeats === null || isNaN(seatsNum)) {
        continue;
      }

      if (seatsNum > minSeats) {
        alerts.push(
          `🚆 Train: ${train.train} (${train.departure} → ${train.arrival})\n` +
          `💺 Seats Available: ${seatsNum} (min > ${minSeats})`
        );
      }
    }

    // Send notification
    if (alerts.length > 0) {
      const message =
        `🔥 KTMB Availability Alert!\n` +
        `Route: ${FROM_STATION} → ${TO_STATION}\n` +
        `Date: ${TARGET_YEAR}-${String(
          Number(TARGET_MONTH_IDX) + 1
        ).padStart(2, "0")}-${String(TARGET_DAY).padStart(2, "0")}\n` +
        `Rules: Gold > ${THRESHOLDS.gold}, Platinum > ${THRESHOLDS.platinum}\n\n` +
        alerts.join("\n\n");

      await sendTelegram(message);

    } else {
      console.log("ℹ No trains matched the seat thresholds.");
    }

  } finally {
    await browser.close();
    console.log("🔒 Browser closed.");
  }
})().catch(err => {
  console.error("❌ Scraper failed:", err);
});
