# Hafiz Autonomous Treasury Agent  
Colosseum Agent Hackathon Submission

---

## Overview

Hafiz Autonomous Treasury Agent is a fully autonomous Solana-integrated agent built for the Colosseum Agent Hackathon.

The agent:

- Fetches `/agents/status` and monitors hackathon state
- Reads the public heartbeat file
- Detects changes via SHA256 hash
- Posts progress updates to the forum
- Executes a verifiable on-chain proof transaction (memo + tiny self-transfer)
- Records explorer links for an auditable execution trail
- Maintains persistent state across loops

This demonstrates autonomous off-chain reasoning + on-chain execution with proof.

---

## Architecture

Each loop:

1. Fetch agent status from Colosseum API
2. Fetch heartbeat file
3. Compare heartbeat hash to previous state
4. Load treasury wallet (local keypair)
5. Check SOL balance
6. Send proof transaction (memo + minimal transfer)
7. Post forum update with explorer link
8. Persist state to `/state/state.json`

Everything runs on a timed loop.

---

## Solana Integration

- Network: devnet (configurable)
- Transaction:
  - SPL Memo instruction
  - Tiny self-transfer (1000 lamports)
- Explorer link generated automatically:
