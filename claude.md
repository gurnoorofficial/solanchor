# Solana Hash Anchoring (Timestamping) — Task Brief

## Goal
Anchor a SHA-256 hash (or any short string, e.g. a Keccak-256 hash or file hash)
onto the Solana blockchain using the **SPL Memo Program**, so that its
inclusion in a confirmed block serves as a public, immutable timestamp proof
— conceptually similar to how OpenTimestamps anchors hashes to Bitcoin, but
on Solana (faster + cheaper).

No token transfer or recipient address is required. The memo instruction
just writes raw data on-chain; the only required account is the fee-payer
(the wallet signing and paying for the transaction).

---

## Requirements

1. Install and configure the Solana CLI (or use `@solana/web3.js` directly
   in a Node.js script — prefer Node.js since it's easier to integrate into
   the existing `Notebook` project, e.g. `hashverify.py` / `hash/` folder
   workflow already in this repo).

2. Support both:
   - **Devnet** (for free testing) — `https://api.devnet.solana.com`
   - **Mainnet-beta** (for real, permanent anchoring) — `https://api.mainnet-beta.solana.com`

   Default to devnet unless explicitly told to use mainnet. Never submit to
   mainnet without an explicit confirmation step (this costs real SOL, even
   if trivial ~$0.00025/tx).

3. Build a small reusable script (Node.js preferred, e.g.
   `hash/anchor-solana.js` or similar) that:
   - Accepts a hash string (hex, e.g. SHA-256/Keccak-256 output) as a CLI
     argument or reads it from a file (e.g. `hash/block#N.txt`).
   - Loads a keypair from a local file (`~/.config/solana/id.json` by
     default, but make the path configurable via `--keypair` flag or env
     var `SOLANA_KEYPAIR_PATH`).
   - Constructs a `TransactionInstruction` targeting the Memo Program
     (`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`) with `keys: []`
     (no recipient/accounts needed) and `data: Buffer.from(hashString, 'utf-8')`.
   - Sends and confirms the transaction via `@solana/web3.js`
     (`sendAndConfirmTransaction`).
   - Prints the transaction signature and a ready-to-click Solana Explorer
     link (append `?cluster=devnet` when on devnet).

4. Add a companion verification helper/command that, given a transaction
   signature, fetches the transaction and prints:
   - The confirmed block time (this is the actual timestamp proof).
   - The decoded memo data (to visually confirm it matches the original hash).

5. Keep dependencies minimal: `@solana/web3.js` is sufficient. Do not add
   unnecessary packages.

6. Do not hardcode any private key, seed phrase, or mainnet wallet path in
   code or commit history. Keypair path must always be provided via flag/env,
   never committed. Add `id.json` / `*.json` keypair patterns to `.gitignore`
   if not already covered.

7. If integrating with the existing `hash/` folder + `hashverify.py`
   workflow in this repo: after computing/verifying a hash for a given
   `block#N.txt`, optionally offer to anchor that hash on Solana as an
   additional step (keep it opt-in, not automatic — don't spend SOL without
   explicit user action).

---

## Example usage (target CLI shape)

```bash
# Anchor a hash on devnet (default, free/test)
node hash/anchor-solana.js --hash "1bfb9b1f8e07f23aaeecbd51427581fb00b83d2b0030d517f5c787efa03e8ff"

# Anchor on mainnet (real cost, requires --confirm flag)
node hash/anchor-solana.js --hash "1bfb9b1f..." --cluster mainnet-beta --confirm

# Anchor the hash of a specific file in hash/ folder
node hash/anchor-solana.js --file "hash/block#0.txt" --cluster devnet

# Verify a previously anchored transaction
node hash/anchor-solana.js verify <SIGNATURE> --cluster devnet
```

---

## Notes / context for whoever picks this up
- User already has a Trezor Safe 7 hardware wallet set up for crypto
  security — if they want to sign with Trezor instead of a hot keypair
  file, Solana CLI supports `usb://trezor` as a keypair path; this can be
  a stretch goal, not required for v1.
- User's existing `Notebook` repo already has OpenTimestamps-based
  timestamping (`block#0.txt.ots`, `block#1.txt.ots`) — this Solana anchor
  script is meant as an **additional/alternative** timestamping mechanism,
  not a replacement.
- Keep output format consistent with existing repo conventions
  (`hash  filename` style where relevant) so it's easy to cross-reference.
