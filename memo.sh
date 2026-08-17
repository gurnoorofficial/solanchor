#!/usr/bin/env bash
# Quick shortcut to anchor a hash on Solana mainnet via Ledger.
# Usage: ./memo.sh <hash>
set -e
cd "$(dirname "$0")"

if [ -z "$1" ]; then
  echo "Usage: ./memo.sh <hash>"
  exit 1
fi

node hash/anchor-solana.js --hash "$1" --cluster mainnet-beta --ledger --confirm
