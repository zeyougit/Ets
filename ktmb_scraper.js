// ktmb_scraper.js
import puppeteer from "puppeteer";

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = process.env.TELEGRAM_CHAT_ID;

const FROM_STATION = process.env.KTMB_FROM || "36000"; // Kulai
const TO_STATION = process.env.KTMB_TO || "20400";     // Kajang
const TARGET_YEAR = process.env.KTMB_YEAR || "2027";
const TARGET_MONTH_IDX = process.env.KTMB_MONTH_IDX || "1"; // 0 = Jan, 1 = Feb
const TARGET_DAY = process.env.KTMB_DAY || "8";

const THRESHOLDS = {
  gold: Number(process.env.KTMB_GOLD_MIN_SEATS || "2"),
  platinum: Number(process.env.KTMB_PLATINUM_MIN_SEATS || "4"),
};

if (!BOT_TOKEN || !CHAT_ID) {
  console.error("❌ Missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID.");
  process.exit(1);
}

function getThreshold(trainName) {
  const normalized = trainName.toLowerCase();
  if (normalized.includes("platinum")) return THRESHOLDS.platinum;
  if (normalized.includes("gold")) return THRESHOLDS.gold;
  return null;
}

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

    if (!res.ok) {
      const body = await res.text();
      console.error(`❌ Telegram API error (${res.status}): ${body}`);
    }
  } catch (err) {
    console.error("❌ Failed to send Telegram message:", err);
  }
}

async function selectLightpickOption(page, selector, value) {
  await page.waitForSelector(selector, { visible: true });
  await page.select(selector, String(value));
  await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    el?.dispatchEvent(new Event("change", { bubbles: true }));
  }, selector);
}

(async () => {
  console.log("🚆 Starting KTMB scraper...");

  const browser = await puppeteer.launch({
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
    ],
  });

  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(30000);

    await page.setUserAgent(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    );

    await page.goto("https://online.ktmb.com.my/Trip", {
      waitUntil: "domcontentloaded",
    });

    // Select origin & destination
    await page.waitForSelector("#FromStationId");
    await page.select("#FromStationId", FROM_STATION);
    await page.select("#ToStationId", TO_STATION);

    // Open date picker & select Y/M/D
    await page.click("#OnwardDate");
    await page.waitForSelector(".lightpick", { visible: true });

    await selectLightpickOption(page, ".lightpick__select-years", TARGET_YEAR);
    await selectLightpickOption(page, ".lightpick__select-months", TARGET_MONTH_IDX);

    const daySelector =
      ".lightpick__day.is-available:not(.is-previous-month):not(.is-next-month)";
    await page.waitForSelector(daySelector);

    const clicked = await page.evaluate(
      (selector, targetDay) => {
        const days = Array.from(document.querySelectorAll(selector));
        const match = days.find((el) => el.textContent?.trim() === String(targetDay));
        if (!match) return false;
        match.click();
        return true;
      },
      daySelector,
      TARGET_DAY
    );

    if (!clicked) {
      throw new Error(`Could not find available day "${TARGET_DAY}" in Lightpick.`);
    }

    // Confirm date only if the picker button is actually visible and clickable
    const confirmBtn = await page.$(".picker-btn");
    if (confirmBtn) {
      const box = await confirmBtn.boundingBox();
      const isVisible = await page.evaluate((el) => {
        if (!el || !el.isConnected) return false;
        const style = window.getComputedStyle(el);
        return (
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          Number(style.opacity) > 0 &&
          !el.disabled
        );
      }, confirmBtn);

      if (box && isVisible) {
        await confirmBtn.scrollIntoViewIfNeeded();
        await confirmBtn.click();
      } else {
        await page.evaluate((el) => el?.click(), confirmBtn);
      }
      await confirmBtn.dispose();
    }

    // Wait for picker to close if day selection already dismissed it
    await page
      .waitForFunction(() => {
        const picker = document.querySelector(".lightpick");
        if (!picker) return true;
        const style = window.getComputedStyle(picker);
        return style.display === "none" || picker.classList.contains("is-hidden");
      }, { timeout: 5000 })
      .catch(() => {});

    // Scroll top and submit
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "auto" }));
    await page.waitForSelector("#btnSubmit", { visible: true });
    await page.click("#btnSubmit");

    // Wait for results
    await page.waitForSelector(".depart-trips tr", { timeout: 60000 });

    const trains = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll(".depart-trips tr"));
      return rows
        .map((row) => {
          const cells = row.querySelectorAll("td");
          if (cells.length < 5) return null;
          return {
            train: cells[0]?.innerText.trim() || "",
            departure: cells[1]?.innerText.trim() || "",
            arrival: cells[2]?.innerText.trim() || "",
            duration: cells[3]?.innerText.replace(/\s+/g, " ").trim() || "",
            seatsText: cells[4]?.innerText.replace(/\s+/g, " ").trim() || "",
            fare: cells[5]?.innerText.trim() || "",
          };
        })
        .filter(Boolean);
    });

    console.log("📌 Scraped trains:", trains);

    const alerts = [];
    for (const train of trains) {
      const match = train.seatsText.match(/\d+/);
      const seatsNum = match ? Number.parseInt(match[0], 10) : NaN;
      const minSeats = getThreshold(train.train);

      if (minSeats === null || Number.isNaN(seatsNum)) continue;

      if (seatsNum > minSeats) {
        alerts.push(
          `🚆 Train: ${train.train} (${train.departure} → ${train.arrival})\n💺 Seats Available: ${seatsNum} (min > ${minSeats})`
        );
      }
    }

    if (alerts.length > 0) {
      const message =
        `🔥 KTMB Availability Alert!\n` +
        `Route: ${FROM_STATION} → ${TO_STATION} | Date: ${TARGET_YEAR}-${String(
          Number(TARGET_MONTH_IDX) + 1
        ).padStart(2, "0")}-${String(TARGET_DAY).padStart(2, "0")}\n` +
        `Rules: Gold > ${THRESHOLDS.gold}, Platinum > ${THRESHOLDS.platinum}\n\n` +
        alerts.join("\n\n");

      await sendTelegram(message);
      console.log("📨 Alert sent to Telegram");
    } else {
      console.log(
        `ℹ No trains matched (Gold > ${THRESHOLDS.gold}, Platinum > ${THRESHOLDS.platinum}).`
      );
    }
  } finally {
    await browser.close();
  }
})();
