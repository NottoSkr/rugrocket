#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$HOME/.local/share/solana/install/active_release/bin:$HOME/.cargo/bin:$PATH"

cd "$ROOT"

echo "Cluster: Solana Devnet"
solana config set --url https://api.devnet.solana.com

if [[ ! -f "$HOME/.config/solana/id.json" ]]; then
  echo "No deployer wallet at ~/.config/solana/id.json"
  echo "Create one with: solana-keygen new --outfile ~/.config/solana/id.json"
  exit 1
fi

PUBKEY="$(solana address)"
echo "Deployer: $PUBKEY"
BAL="$(solana balance | awk '{print $1}')"
echo "Balance: $BAL SOL"

# Devnet faucet is rate-limited. Ask twice if the first drop is short.
if awk "BEGIN {exit !($BAL < 2)}"; then
  echo "Requesting a devnet airdrop..."
  solana airdrop 2 || true
  sleep 2
  solana airdrop 2 || true
fi

mkdir -p target/deploy
if [[ ! -f keys/rug_rocket-keypair.json ]]; then
  echo "Missing keys/rug_rocket-keypair.json"
  echo "This keypair is kept local so the program id stays 7eBPkKSGuG5zrUA4PpHkHbpopKGzD7Lhbg4yq6yjA9te."
  exit 1
fi
cp keys/rug_rocket-keypair.json target/deploy/rug_rocket-keypair.json

anchor build
anchor deploy --provider.cluster devnet

PROGRAM_ID="$(solana address -k target/deploy/rug_rocket-keypair.json)"
echo
echo "Deployed Rug Rocket program: $PROGRAM_ID"
echo "Set NEXT_PUBLIC_RUG_ROCKET_PROGRAM_ID=$PROGRAM_ID for the web app."
echo "MagicBlock ER: https://devnet.magicblock.app"
echo "Magic Router:  https://devnet-router.magicblock.app"
