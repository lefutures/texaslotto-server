/**
 * Texas Lotto Winner Alerts — Backend Server
 * Pick 6 numbers (1-54)
 * Draws: Wednesday & Saturday at 10:12 PM CT
 */

const express = require("express");
const twilio = require("twilio");
const cron = require("node-cron");
const axios = require("axios");
const fs = require("fs");

const app = express();
app.use(express.json());

const TWILIO_ACCOUNT_SID = process.env.TWILIO_ACCOUNT_SID;
const TWILIO_AUTH_TOKEN = process.env.TWILIO_AUTH_TOKEN;
const TWILIO_FROM_NUMBER = process.env.TWILIO_FROM_NUMBER;

console.log("TWILIO_ACCOUNT_SID:", TWILIO_ACCOUNT_SID ? "SET" : "MISSING");
console.log("TWILIO_AUTH_TOKEN:", TWILIO_AUTH_TOKEN ? "SET" : "MISSING");
console.log("TWILIO_FROM_NUMBER:", TWILIO_FROM_NUMBER ? "SET" : "MISSING");

const client = twilio(TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN);

const DB_FILE = "./users.json";

function loadUsers() {
  if (!fs.existsSync(DB_FILE)) fs.writeFileSync(DB_FILE, "{}");
  return JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
}

function saveUsers(users) {
  fs.writeFileSync(DB_FILE, JSON.stringify(users, null, 2));
}

const PRIZES = {
  "6": "JACKPOT",
  "5": 2000,
  "4": 50,
  "3": 3,
};

function checkTicket(ticket, draw) {
  const matched = ticket.numbers.filter(n => draw.numbers.includes(n)).length;
  const prize = PRIZES[`${matched}`] || 0;
  return { matched, prize };
}

async function fetchLatestDrawing() {
  try {
    const url = "https://www.txlottery.org/export/sites/lottery/Games/Lotto_Texas/Winning_Numbers/lotto.csv";
    const res = await axios.get(url, { timeout: 10000 });
    const lines = res.data.trim().split("\n");
    const latest = lines[1].split(",");
    const nums = [
      parseInt(latest[2]),
      parseInt(latest[3]),
      parseInt(latest[4]),
      parseInt(latest[5]),
      parseInt(latest[6]),
      parseInt(latest[7]),
    ];
    return {
      numbers: nums,
      date: latest[0],
    };
  } catch (err) {
    console.error("Could not fetch TX Lotto results:", err.message);
    throw err;
  }
}

function buildWinMessage(draw, ticketResults, totalWon, hasJackpot) {
  const winningNums = draw.numbers.join("-");
  const lines = ticketResults
    .map((r, i) => {
      if (!r.prize) return null;
      if (r.prize === "JACKPOT") return `  Ticket ${i+1}: JACKPOT WINNER!`;
      return `  Ticket ${i+1}: +$${r.prize.toLocaleString()} (${r.matched} matched)`;
    })
    .filter(Boolean);
  const summary = hasJackpot
    ? "YOU HIT THE JACKPOT! Contact TX Lottery immediately!"
    : `Total: $${totalWon.toLocaleString()}`;
  return [
    `YOU WON! Texas Lotto — ${draw.date}`,
    `Winning: ${winningNums}`,
    ``,
    lines.join("\n"),
    ``,
    summary,
    `Check your tickets to claim your prize!`,
  ].join("\n");
}

async function sendSms(toPhone, message) {
  return client.messages.create({
    body: message,
    from: TWILIO_FROM_NUMBER,
    to: `+1${toPhone}`,
  });
}

async function checkAllUsersAndNotify() {
  console.log(`\n[${new Date().toLocaleString()}] Checking Texas Lotto results...`);
  let draw;
  try {
    draw = await fetchLatestDrawing();
    console.log(`Draw: ${draw.numbers.join("-")} (${draw.date})`);
  } catch (err) {
    console.error("Could not fetch results:", err.message);
    return;
  }
  const users = loadUsers();
  const phones = Object.keys(users);
  console.log(`Checking ${phones.length} registered users...`);
  let winnersCount = 0;
  for (const phone of phones) {
    const user = users[phone];
    if (!user.active) continue;
    const ticketResults = user.tickets.map(t => checkTicket(t, draw));
    const totalWon = ticketResults.reduce((s, r) => {
      if (!r.prize || r.prize === "JACKPOT") return s;
      return s + r.prize;
    }, 0);
    const hasJackpot = ticketResults.some(r => r.prize === "JACKPOT");
    if (totalWon > 0 || hasJackpot) {
      try {
        const message = buildWinMessage(draw, ticketResults, totalWon, hasJackpot);
        await sendSms(phone, message);
        console.log(`Texted winner: ***${phone.slice(-4)}`);
        winnersCount++;
      } catch (err) {
        console.error(`Failed to text ${phone.slice(-4)}:`, err.message);
      }
    }
  }
  console.log(`Done. ${winnersCount} winner(s) notified.`);
}

cron.schedule("12 22 * * 3,6", checkAllUsersAndNotify, {
  timezone: "America/Chicago"
});

app.post("/register", (req, res) => {
  const { phone, tickets } = req.body;
  if (!phone || !tickets || !Array.isArray(tickets)) {
    return res.status(400).json({ error: "Phone and tickets are required." });
  }
  const users = loadUsers();
  users[phone] = { tickets, registeredAt: new Date().toISOString(), active: true };
  saveUsers(users);
  console.log(`New user: ***${phone.slice(-4)} with ${tickets.length} ticket(s)`);
  res.json({ success: true, message: "Registered! You'll be texted only when you win." });
});

app.post("/update-tickets", (req, res) => {
  const { phone, tickets } = req.body;
  if (!phone || !tickets) {
    return res.status(400).json({ error: "Phone and tickets are required." });
  }
  const users = loadUsers();
  if (!users[phone]) {
    return res.status(404).json({ error: "Phone not registered." });
  }
  users[phone].tickets = tickets;
  users[phone].updatedAt = new Date().toISOString();
  saveUsers(users);
  res.json({ success: true, message: "Tickets updated!" });
});

app.post("/cancel", (req, res) => {
  const { phone } = req.body;
  const users = loadUsers();
  if (users[phone]) {
    users[phone].active = false;
    saveUsers(users);
  }
  res.json({ success: true });
});

app.get("/check-now", async (req, res) => {
  res.json({ status: "Checking Texas Lotto results now!" });
  await checkAllUsersAndNotify();
});

app.get("/stats", (req, res) => {
  const users = loadUsers();
  const active = Object.values(users).filter(u => u.active).length;
  res.json({
    totalUsers: Object.keys(users).length,
    activeSubscribers: active,
    estimatedAnnualRevenue: `$${(active * 2.54).toFixed(2)}`,
  });
});

app.get("/privacy", (req, res) => {
  const path = require("path");
  res.sendFile(path.join(__dirname, "privacy.html"));
});

app.get("/health", (req, res) => {
  res.json({ status: "running", schedule: "Wed & Sat at 10:12 PM CT" });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Texas Lotto Winner Alerts server running on port ${PORT}`);
  console.log("Schedule: Wednesday & Saturday at 10:12 PM Central");
});