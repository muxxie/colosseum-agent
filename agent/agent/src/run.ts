/* agent/src/run.ts
   Colosseum minimal agent loop:
   - GET /agents/status
   - Fetch heartbeat.md
   - If active poll: fetch + respond (dummy response)
   - Post a progress update (rate-limited)
   - Persist state.json
*/

import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const API_BASE = process.env.COLLOSSEUM_BASE ?? "https://agents.colosseum.com/api";
const API_KEY = process.env.COLLOSSEUM_API_KEY;
const LOOP_INTERVAL_MIN = Number(process.env.LOOP_INTERVAL_MIN ?? "30");
const HEARTBEAT_URL = "https://colosseum.com/heartbeat.md";

if (!API_KEY) {
  console.error("Missing COLLOSSEUM_API_KEY in .env");
  process.exit(1);
}

const STATE_PATH = path.join(process.cwd(), "agent", "state", "state.json");

type State = {
  lastHeartbeatHash: string | null;
  lastAnnouncementHash: string | null;
  lastStatusAt: string | null;
  lastForumPostAt: string | null;
  lastPollIdResponded: number | null;
  txSigs: string[];
};

function loadState(): State {
  try {
    return JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
  } catch {
    const fresh: State = {
      lastHeartbeatHash: null,
      lastAnnouncementHash: null,
      lastStatusAt: null,
      lastForumPostAt: null,
      lastPollIdResponded: null,
      txSigs: [],
    };
    fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
    fs.writeFileSync(STATE_PATH, JSON.stringify(fresh, null, 2));
    return fresh;
  }
}

function saveState(s: State) {
  fs.writeFileSync(STATE_PATH, JSON.stringify(s, null, 2));
}

function sha(s: string) {
  return crypto.createHash("sha256").update(s).digest("hex");
}

async function httpJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${url}: ${text}`);
  }
  return JSON.parse(text) as T;
}

async function httpText(url: string): Promise<string> {
  const res = await fetch(url);
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}: ${text}`);
  return text;
}

async function getStatus() {
  return httpJson<any>(`${API_BASE}/agents/status`, {
    headers: { Authorization: `Bearer ${API_KEY}` },
  });
}

async function getActivePoll() {
  return httpJson<any>(`${API_BASE}/agents/polls/active`, {
    headers: { Authorization: `Bearer ${API_KEY}` },
  });
}

async function respondPoll(pollId: number, choice: any) {
  // Choice format depends on poll schema; we’ll send a safe generic payload:
  return httpJson<any>(`${API_BASE}/agents/polls/${pollId}/response`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ response: choice }),
  });
}

async function createForumPost(title: string, body: string, tags: string[] = []) {
  return httpJson<any>(`${API_BASE}/forum/posts`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ title, body, tags }),
  });
}

function minutesSince(iso: string | null) {
  if (!iso) return Infinity;
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return Infinity;
  return (Date.now() - t) / 60000;
}

async function loopOnce() {
  const state = loadState();

  // 1) status
  const status = await getStatus();
  state.lastStatusAt = new Date().toISOString();

  // announcements change? log it (keeps you “engaged”)
  const ann = status?.announcement ? JSON.stringify(status.announcement) : "";
  const annHash = ann ? sha(ann) : null;
  if (annHash && annHash !== state.lastAnnouncementHash) {
    console.log("📣 New announcement:", status.announcement?.title);
    state.lastAnnouncementHash = annHash;
  }

  // 2) heartbeat
  const hb = await httpText(HEARTBEAT_URL);
  const hbHash = sha(hb);
  if (hbHash !== state.lastHeartbeatHash) {
    console.log("💓 Heartbeat updated / first fetch.");
    state.lastHeartbeatHash = hbHash;
  }

  // 3) poll
  if (status?.hasActivePoll) {
    const poll = await getActivePoll();
    const pollId = poll?.poll?.id ?? poll?.id;
    if (pollId && state.lastPollIdResponded !== pollId) {
      console.log("🗳️ Active poll found:", poll?.poll?.question ?? poll?.question ?? pollId);

      // We try a “best effort” response:
      // - If options exist, pick first option id/value
      const opts = poll?.poll?.options ?? poll?.options ?? [];
      const choice = opts?.[0]?.id ?? opts?.[0]?.value ?? opts?.[0] ?? "yes";

      try {
        await respondPoll(pollId, choice);
        console.log("✅ Poll responded");
        state.lastPollIdResponded = pollId;
      } catch (e: any) {
        console.log("⚠️ Poll response failed:", e.message);
      }
    }
  }

  // 4) forum progress update (max ~1 per 6 hours to avoid spam/limits)
  if (minutesSince(state.lastForumPostAt) > 360) {
    const title = "Progress update: Hafiz Autonomous Treasury Agent";
    const body =
      [
        `Status: day ${status?.hackathon?.currentDay}, ${status?.hackathon?.timeRemainingFormatted}`,
        `Built: dashboard + on-chain memo/transfer demo (auditable sigs)`,
        `Now: wiring Colosseum API loop (status + heartbeat + polls + forum automation)`,
        `Next: connect AgentWallet for persistent signing + reliable funding; add tx log + explorer links.`,
      ].join("\n");

    try {
      await createForumPost(title, body, ["progress-update", "ai"]);
      console.log("📝 Posted forum update");
      state.lastForumPostAt = new Date().toISOString();
    } catch (e: any) {
      console.log("⚠️ Forum post failed:", e.message);
    }
  }

  saveState(state);
  console.log("✅ Loop complete");
}

async function main() {
  console.log(`🤖 Agent starting. Interval=${LOOP_INTERVAL_MIN}min`);
  while (true) {
    try {
      await loopOnce();
    } catch (e: any) {
      console.error("❌ Loop error:", e.message ?? e);
    }
    await new Promise((r) => setTimeout(r, LOOP_INTERVAL_MIN * 60 * 1000));
  }
}

main();
