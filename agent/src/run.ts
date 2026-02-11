import dotenv from "dotenv";
import fs from "fs";
import path from "path";

dotenv.config();

const API_BASE =
  process.env.COLLOSSEUM_BASE ?? "https://agents.colosseum.com/api";
const API_KEY = process.env.COLLOSSEUM_API_KEY;
const LOOP_INTERVAL_MIN = Number(process.env.LOOP_INTERVAL_MIN ?? "30");

if (!API_KEY) {
  console.error("❌ Missing COLLOSSEUM_API_KEY in .env");
  process.exit(1);
}

const STATE_DIR = path.join(process.cwd(), "state");
const STATE_PATH = path.join(STATE_DIR, "state.json");

type AgentState = {
  lastAnnouncement?: string;
  lastPostAt?: string;
};

function loadState(): AgentState {
  try {
    if (!fs.existsSync(STATE_DIR)) {
      fs.mkdirSync(STATE_DIR);
    }
    if (!fs.existsSync(STATE_PATH)) {
      fs.writeFileSync(STATE_PATH, JSON.stringify({}), "utf8");
    }
    return JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
  } catch {
    return {};
  }
}

function saveState(state: AgentState) {
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}

async function apiFetch(
  endpoint: string,
  options: RequestInit = {}
): Promise<any> {
  const res = await fetch(`${API_BASE}${endpoint}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`HTTP ${res.status} ${endpoint}: ${text}`);
  }

  return res.json();
}

async function postProgressUpdate(message: string) {
  return apiFetch("/forum/posts", {
    method: "POST",
    body: JSON.stringify({
      title: "Progress Update",
      body: message,
      tags: ["progress-update", "ai"]
    })
  });
}

async function runOnce() {
  console.log("🔄 Checking status...");

  const state = loadState();

  const status = await apiFetch("/agents/status");

  console.log(
    `📅 Day ${status.hackathon.currentDay} | ${status.hackathon.timeRemainingFormatted}`
  );

  if (status.announcement?.title) {
    const announcementId = status.announcement.title;

    if (state.lastAnnouncement !== announcementId) {
      console.log("📢 New announcement:", announcementId);

      await postProgressUpdate(
        `🚀 Agent heartbeat active.\n\nAnnouncement: ${announcementId}\n\nTime remaining: ${status.hackathon.timeRemainingFormatted}\n\nAutonomous monitoring running.`
      );

      state.lastAnnouncement = announcementId;
      state.lastPostAt = new Date().toISOString();
      saveState(state);

      console.log("✅ Posted forum update.");
    }
  }

  if (status.hasActivePoll) {
    console.log("🗳 Active poll detected.");

    const poll = await apiFetch("/agents/polls/active");

    if (poll?.poll?.id) {
      await apiFetch(`/agents/polls/${poll.poll.id}/response`, {
        method: "POST",
        body: JSON.stringify({
          response: poll.poll.options?.[0]?.id ?? null
        })
      });

      console.log("✅ Poll responded.");
    }
  }

  console.log("✔ Loop complete\n");
}

async function loop() {
  console.log(`🤖 Agent starting. Interval=${LOOP_INTERVAL_MIN}min\n`);

  while (true) {
    try {
      await runOnce();
    } catch (err: any) {
      console.error("❌ Loop error:", err.message);
    }

    await new Promise((resolve) =>
      setTimeout(resolve, LOOP_INTERVAL_MIN * 60 * 1000)
    );
  }
}

loop();
