
// ktmb_scraper.js

import puppeteer from "puppeteer";

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = process.env.TELEGRAM_CHAT_ID;

const FROM_STATION = process.env.KTMB_FROM || "36000"; // Kulai
const TO_STATION = process.env.KTMB_TO || "20400";     // Kajang

const TARGET_YEAR = process.env.KTMB_YEAR || "2027";
const TARGET_MONTH_IDX = process.env.KTMB_MONTH_IDX || "1";
// 0 = January, 1 = February, 2 = March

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
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        chat_id: CHAT_ID,
        text: message,
      }),
    });

    const result = await res.json();

    if (!res.ok || !result.ok) {
      console.error("❌ Telegram API error:", result);
      return false;
    }

    console.log("📨 Telegram message sent successfully.");
    return true;

  } catch (err) {
    console.error("❌ Failed to send Telegram message:", err);
    return false;
  }
}

async function selectLightpickOption(page, selector, value) {
  await page.waitForSelector(selector, { visible: true });

  await page.select(selector, String(value));

  // Allow Lightpick to update its calendar
  await new Promise((resolve) => setTimeout(resolve, 300));
}

(async () => {
  console.log("🚆 Starting KTMB scraper...");

  console.log("Configuration:", {
    from: FROM_STATION,
    to: TO_STATION,
    date: `${TARGET_YEAR}-${String(Number(TARGET_MONTH_IDX) + 1).padStart(2, "0")}-${String(TARGET_DAY).padStart(2, "0")}`,
    goldThreshold: THRESHOLDS.gold,
    platinumThreshold: THRESHOLDS.platinum,
  });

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

    // --------------------------------------------------
    // 1. Open KTMB website
    // --------------------------------------------------

    console.log("🌐 Opening KTMB website...");

    await page.goto("https://online.ktmb.com.my/Trip", {
      waitUntil: "domcontentloaded",
      timeout: 60000,
    });

    // Wait for station options to load
    await page.waitForFunction(
      (from, to) => {
        const fromEl = document.querySelector("#FromStationId");
        const toEl = document.querySelector("#ToStationId");

        return (
          fromEl?.querySelector(`option[value="${from}"]`) &&
          toEl?.querySelector(`option[value="${to}"]`)
        );
      },
      { timeout: 60000 },
      FROM_STATION,
      TO_STATION
    );

    console.log("✅ KTMB page loaded.");

    // --------------------------------------------------
    // 2. Select origin and destination
    // --------------------------------------------------

    console.log("🚉 Selecting stations...");

    await page.select("#FromStationId", FROM_STATION);
    await page.select("#ToStationId", TO_STATION);

    // --------------------------------------------------
    // 3. Open date picker
    // --------------------------------------------------

    console.log("📅 Opening date picker...");

    await page.waitForSelector("#OnwardDate");

    await page.click("#OnwardDate");

    await page.waitForSelector(".lightpick", {
      visible: true,
    });

    // --------------------------------------------------
    // 4. Select year and month
    // --------------------------------------------------

    console.log("📆 Selecting year and month...");

    await selectLightpickOption(
      page,
      ".lightpick__select-years",
      TARGET_YEAR
    );

    await selectLightpickOption(
      page,
      ".lightpick__select-months",
      TARGET_MONTH_IDX
    );

    // --------------------------------------------------
    // 5. Select target day
    // --------------------------------------------------

    console.log(`📌 Selecting day ${TARGET_DAY}...`);

    const daySelector =
      ".lightpick__day.is-available:not(.is-previous-month):not(.is-next-month)";

    await page.waitForSelector(daySelector);

    const clicked = await page.evaluate(
      (selector, targetDay) => {
        const days = Array.from(
          document.querySelectorAll(selector)
        );

        const match = days.find(
          (el) => el.textContent.trim() === String(targetDay)
        );

        if (!match) return false;

        match.click();

        return true;
      },
      daySelector,
      TARGET_DAY
    );

    if (!clicked) {
      throw new Error(
        `Could not find available day "${TARGET_DAY}" in Lightpick.`
      );
    }

    console.log("✅ Date selected.");

    // --------------------------------------------------
    // 6. Confirm date
    // --------------------------------------------------

    const confirmBtn = await page.$(".picker-btn");

    if (confirmBtn) {
      const isVisible = await confirmBtn.evaluate((el) => {
        const style = window.getComputedStyle(el);

        return (
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          Number(style.opacity) > 0 &&
          !el.disabled
        );
      });

      if (isVisible) {
        await confirmBtn.evaluate((el) => {
          el.scrollIntoView({
            behavior: "auto",
            block: "center",
          });
        });

        await confirmBtn.click();
        console.log("✅ Date confirmed.");
      } else {
        console.log("ℹ Confirm button not visible; checking picker state.");
      }

      await confirmBtn.dispose();
    }

    // Wait for picker to close
    await page.waitForFunction(
      () => {
        const picker = document.querySelector(".lightpick");

        if (!picker) return true;

        const style = window.getComputedStyle(picker);

        return (
          style.display === "none" ||
          style.visibility === "hidden" ||
          picker.classList.contains("is-hidden")
        );
      },
      { timeout: 5000 }
    ).catch(() => {
      console.log("⚠ Date picker did not report closed.");
    });

    // --------------------------------------------------
    // 7. Submit search
    // --------------------------------------------------

    console.log("🔍 Searching for trains...");

    await page.evaluate(() => {
      window.scrollTo({
        top: 0,
        behavior: "auto",
      });
    });

    await page.waitForSelector("#btnSubmit", {
      visible: true,
    });

    await page.click("#btnSubmit");

    // --------------------------------------------------
    // 8. Wait for train results
    // --------------------------------------------------

    console.log("⏳ Waiting for train results...");

    await page.waitForSelector(".depart-trips tr", {
      timeout: 60000,
    });

    // --------------------------------------------------
    // 9. Extract train information
    // --------------------------------------------------

    const trains = await page.evaluate(() => {
      const rows = Array.from(
        document.querySelectorAll(".depart-trips tr")
      );

      return rows
        .map((row) => {
          const cells = row.querySelectorAll("td");

          if (cells.length < 5) return null;

          return {
            train: cells[0]?.innerText.trim() || "",
            departure: cells[1]?.innerText.trim() || "",
            arrival: cells[2]?.innerText.trim() || "",
            duration:
              cells[3]?.innerText.replace(/\s+/g, " ").trim() || "",
            seatsText:
              cells[4]?.innerText.replace(/\s+/g, " ").trim() || "",
            fare: cells[5]?.innerText.trim() || "",
          };
        })
        .filter(Boolean);
    });

    console.log("📌 Scraped trains:");

    for (const train of trains) {
      console.log({
        train: train.train,
        departure: train.departure,
        arrival: train.arrival,
        seatsText: train.seatsText,
      });
    }

    // --------------------------------------------------
    // 10. Filter trains by seat availability
    // --------------------------------------------------

    const alerts = [];

    for (const train of trains) {
      const minSeats = getThreshold(train.train);

      if (minSeats === null) {
        console.log(`⏭ Skipping unsupported train: ${train.train}`);
        continue;
      }

      // Extract seat number
      const match = train.seatsText.match(/\d+/);

      const seatsNum = match
        ? Number.parseInt(match[0], 10)
        : NaN;

      if (Number.isNaN(seatsNum)) {
        console.log(
          `⚠ Cannot extract seat count for ${train.train}: ${train.seatsText}`
        );
        continue;
      }

      console.log(
        `🚆 ${train.train}: ${seatsNum} seats (threshold > ${minSeats})`
      );

      if (seatsNum > minSeats) {
        alerts.push(
          `🚆 Train: ${train.train} (${train.departure} → ${train.arrival})\n` +
          `💺 Seats Available: ${seatsNum} (min > ${minSeats})`
        );
      }
    }

    // --------------------------------------------------
    // 11. Send Telegram notification
    // --------------------------------------------------

    if (alerts.length > 0) {
      const message =
        `🔥 KTMB Availability Alert!\n` +
        `Route: ${FROM_STATION} → ${TO_STATION}\n` +
        `Date: ${TARGET_YEAR}-${String(
          Number(TARGET_MONTH_IDX) + 1
        ).padStart(2, "0")}-${String(TARGET_DAY).padStart(2, "0")}\n` +
        `Rules: Gold > ${THRESHOLDS.gold}, Platinum > ${THRESHOLDS.platinum}\n\n` +
        alerts.join("\n\n");

      const sent = await sendTelegram(message);

      if (sent) {
        console.log("📨 Alert sent to Telegram.");
      } else {
        console.error("❌ Telegram notification failed.");
      }

    } else {
      console.log(
        `ℹ No trains matched (Gold > ${THRESHOLDS.gold}, Platinum > ${THRESHOLDS.platinum}).`
      );
    }

  } catch (err) {
    console.error("❌ Scraper failed:", err);

    // Save screenshot for debugging
    try {
      const pages = await browser.pages();
      const page = pages[pages.length - 1];

      if (page) {
        await page.screenshot({
          path: "ktmb_error.png",
          fullPage: true,
        });

        console.log("📸 Error screenshot saved as ktmb_error.png");
      }
    } catch (screenshotErr) {
      console.error("Could not save screenshot:", screenshotErr);
    }

  } finally {
    await browser.close();
    console.log("🔒 Browser closed.");
  }
})();
