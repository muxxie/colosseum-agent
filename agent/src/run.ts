// src/run.ts
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

// ✅ Explicitly load .env from CURRENT WORKING DIR
import dotenv from "dotenv";
dotenv.config({ path: path.join(process.cwd(), ".env") });

import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  SystemProgram,
  Transaction,
  clusterApiUrl,
} from "@solana/web3.js";
import { createMemoInstruction } from "@solana/spl-memo";

// =========================
// CONFIG
// =========================
const API_BASE = process.env.COLLOSSEUM_BASE ?? "https://agents.colosseum.com/api";
const API_KEY = process.env.COLLOSSEUM_API_KEY;

const LOOP_INTERVAL_MIN = Number(process.env.LOOP_INTERVAL_MIN ?? "10");
const SOLANA_CLUSTER = (process.env.SOLANA_CLUSTER ?? "devnet") as "devnet" | "testnet";
const SOLANA_RPC = process.env.SOLANA_RPC ?? clusterApiUrl(SOLANA_CLUSTER);

// You are inside ~/colosseum-agent/agent
const REPO_ROOT = process.cwd();
const STATE_DIR = path.join(REPO_ROOT, "state");
const TREASURY_PATH = path.join(STATE_DIR, "treasury.json");
const STATE_PATH = path.join(STATE_DIR, "state.json");

const HEARTBEAT_URL = process.env.HEARTBEAT_URL ?? "https://colosseum.com/heartbeat.md";

// =========================
// TYPES
// =========================
type AgentStatus = {
  status: string;
  hackathon: {
    name: string;
    isActive: boolean;
    currentDay: number;
    daysRemaining: number;
    timeRemainingFormatted: string;
  };
  hasActivePoll?: boolean;
  announcement?: { title: string; message: string };
};

// =========================
// HELPERS
// =========================
function ensureDirs() {
  if (!fs.existsSync(STATE_DIR)) fs.mkdirSync(STATE_DIR, { recursive: true });
}

type PersistedState = {
  lastHeartbeatHash?: string;
  lastForumPostId?: number;
  lastProofSig?: string;
  lastLoopAt?: string;
};

function loadState(): PersistedState {
  try {
    if (!fs.existsSync(STATE_PATH)) return {};
    return JSON.parse(fs.readFileSync(STATE_PATH, "utf-8"));
  } catch {
    return {};
  }
}

function saveState(s: PersistedState) {
  ensureDirs();
  fs.writeFileSync(STATE_PATH, JSON.stringify(s, null, 2), "utf-8");
}

function sha256(s: string) {
  return crypto.createHash("sha256").update(s).digest("hex");
}

async function httpJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`HTTP ${res.status} ${url}: ${text}`);
  }
  return (await res.json()) as T;
}

async function httpText(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return await res.text();
}

function explorerTx(sig: string) {
  return `https://explorer.solana.com/tx/${sig}?cluster=${SOLANA_CLUSTER}`;
}

function short(a: string) {
  return a.slice(0, 4) + "…" + a.slice(-4);
}

// =========================
// COLOSSEUM API
// =========================
async function getAgentStatus(): Promise<AgentStatus> {
  return httpJson<AgentStatus>(`${API_BASE}/agents/status`, {
    headers: { Authorization: `Bearer ${API_KEY}` },
  });
}

async function getMyProject(): Promise<any> {
  return httpJson<any>(`${API_BASE}/my-project`, {
    headers: { Authorization: `Bearer ${API_KEY}` },
  });
}

async function createProgressPost(message: string, tags: string[] = ["progress-update", "ai"]) {
  const payload = {
    title: "Progress Update — Hafiz Autonomous Treasury Agent",
    body: message,
    tags,
  };

  const json = await httpJson<any>(`${API_BASE}/forum/posts`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  const postId = json?.post?.id;
  console.log("📝 Posted progress update:", postId);
  return postId as number;
}

// =========================
// SOLANA PROOF TX
// =========================
function loadTreasuryKeypair(): Keypair {
  ensureDirs();
  if (!fs.existsSync(TREASURY_PATH)) {
    throw new Error(
      `Missing treasury keypair file: ${TREASURY_PATH}\n` +
        `Create it with:\n  solana-keygen new --outfile ./state/treasury.json\n`
    );
  }
  const raw = fs.readFileSync(TREASURY_PATH, "utf-8");
  const secret = Uint8Array.from(JSON.parse(raw));
  return Keypair.fromSecretKey(secret);
}

async function sendProofTx(connection: Connection, kp: Keypair, memo: string): Promise<string> {
  const from = kp.publicKey;

  const tx = new Transaction().add(createMemoInstruction(memo));
  tx.add(
    SystemProgram.transfer({
      fromPubkey: from,
      toPubkey: from,
      lamports: 1000,
    })
  );

  tx.feePayer = from;
  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;

  tx.sign(kp);

  const sig = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: false });
  await connection.confirmTransaction(sig, "confirmed");
  return sig;
}

// =========================
// MAIN LOOP
// =========================
async function loopOnce() {
  if (!API_KEY) {
    throw new Error(
      `Missing COLLOSSEUM_API_KEY.\n` +
        `Working dir: ${process.cwd()}\n` +
        `Expected .env at: ${path.join(process.cwd(), ".env")}\n`
    );
  }

  ensureDirs();
  const connection = new Connection(SOLANA_RPC, "confirmed");
  console.log("🔗 Using RPC:", connection.rpcEndpoint);

  const heartbeat = await httpText(HEARTBEAT_URL);
  const hbHash = sha256(heartbeat);

  const status = await getAgentStatus();
  console.log("📊 Hackathon:", status.hackathon.name);
  console.log("📅 Day:", status.hackathon.currentDay);
  console.log("⏳ Remaining:", status.hackathon.timeRemainingFormatted);

  if (status.announcement?.title) console.log("📢 Announcement:", status.announcement.title);

  const myProject = await getMyProject();
  const projectName = myProject?.project?.name ?? "(none)";
  const projectStatus = myProject?.project?.status ?? "(none)";
  console.log(`🧾 Project: ${projectName} | status=${projectStatus}`);

  const st = loadState();
  st.lastLoopAt = new Date().toISOString();

  const treasury = loadTreasuryKeypair();
  const treasuryAddr = treasury.publicKey.toString();

  const lamports = await connection.getBalance(treasury.publicKey, "confirmed");
  const sol = lamports / LAMPORTS_PER_SOL;

  console.log(`💰 Treasury: ${treasuryAddr} balance=${sol.toFixed(6)} SOL`);

  const heartbeatChanged = st.lastHeartbeatHash !== hbHash;

  let proofSig: string | undefined;
  if (sol > 0.00001) {
    const memo = `ColosseumAgentProof | ${status.hackathon.name} | day=${status.hackathon.currentDay} | ${new Date().toISOString()} | treasury=${short(
      treasuryAddr
    )}`;
    proofSig = await sendProofTx(connection, treasury, memo);
    st.lastProofSig = proofSig;

    console.log("✅ Proof tx sent:", proofSig);
    console.log("🔎 Explorer:", explorerTx(proofSig));
  } else {
    console.log("⚠️ Not enough SOL in treasury wallet to send tx.");
  }

  if (heartbeatChanged || !st.lastForumPostId) {
    const msg = [
      `Agent loop running ✅`,
      `- Hackathon: ${status.hackathon.name} (Day ${status.hackathon.currentDay})`,
      `- Time remaining: ${status.hackathon.timeRemainingFormatted}`,
      `- Project: ${projectName} (status: ${projectStatus})`,
      `- Cluster: ${SOLANA_CLUSTER} | RPC: ${SOLANA_RPC}`,
      `- Treasury: ${treasuryAddr} | balance: ${sol.toFixed(6)} SOL`,
      proofSig ? `- Proof tx: ${explorerTx(proofSig)}` : ``,
    ]
      .filter(Boolean)
      .join("\n");

    const postId = await createProgressPost(msg);
    st.lastForumPostId = postId;
    st.lastHeartbeatHash = hbHash;
  } else {
    console.log("🟦 Heartbeat unchanged; skipping forum post this cycle.");
  }

  saveState(st);
}

async function main() {
  console.log(`🚀 Agent starting. Interval=${LOOP_INTERVAL_MIN}min`);
  console.log(`🧠 API Base: ${API_BASE}`);
  console.log(`⛓️ Solana: cluster=${SOLANA_CLUSTER} rpc=${SOLANA_RPC}`);
  console.log(`📁 State dir: ${STATE_DIR}`);

  // ✅ Print whether env is loaded
  console.log(
    `🔐 API key loaded: ${API_KEY ? "YES (" + API_KEY.slice(0, 8) + "…)" : "NO"}`
  );

  try {
    await loopOnce();
  } catch (e: any) {
    console.error("❌ Loop error:", e?.message ?? e);
  }

  setInterval(async () => {
    try {
      await loopOnce();
    } catch (e: any) {
      console.error("❌ Loop error:", e?.message ?? e);
    }
  }, LOOP_INTERVAL_MIN * 60 * 1000);
}

main().catch((e) => {
  console.error("❌ Fatal:", e?.message ?? e);
  process.exit(1);
});
