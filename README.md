# solana_memo

Anchor a hash (SHA-256, Keccak-256, or any short string) on the Solana
blockchain using the SPL Memo Program, as a public, immutable timestamp
proof — similar to how OpenTimestamps anchors hashes to Bitcoin, but on
Solana (faster + cheaper). No token transfer or recipient account is
needed; the only required account is the fee-payer signing the transaction.

## Install

```bash
npm install
```

Ledger hardware wallet signing (optional, only needed for `--ledger`) is
included via `@ledgerhq/hw-app-solana` / `@ledgerhq/hw-transport-node-hid`.

Trezor hardware wallet signing (optional, only needed for `--trezor`) is
included via `@trezor/connect`.

## Easiest way: interactive menu

```bash
npm run solana
```

Shows a menu (anchor on devnet, anchor on mainnet via Ledger or Trezor,
verify a transaction) and asks for whatever input it needs — no flags to
remember.

## Web UI

```bash
npm run web            # serves on http://0.0.0.0:5001 (override with PORT=...)
```

Anchor and verify from the browser. Signing happens in a browser wallet
(Phantom / Solflare / Backpack — Ledger and Trezor work through them) or a
devnet-only burner key; the server holds no keys. It only serves the UI and
proxies a whitelisted set of Solana RPC methods (`/rpc/devnet`,
`/rpc/mainnet-beta`). Files are hashed locally in the browser.

**USB Ledger / Trezor in the browser** need a secure context, so open the UI via
`http://localhost:5001` (not `http://<server-ip>`). Run it on the machine the
device is plugged into, or forward the port: `ssh -L 5001:localhost:5001 user@server`.
On Linux, install the Ledger / Trezor udev rules so Chrome can open the device.
"Import secret key" keeps the key in tab memory only (nothing saved or sent);
over plain http it is limited to devnet.

**All wallets / WalletConnect** (Reown AppKit modal: installed extensions, a
searchable list of 160+ wallets with deep links, or a QR) needs a free project ID from
https://cloud.reown.com. Put it in `web/config.local.json` (gitignored):

```json
{ "walletConnectProjectId": "<your project id>" }
```

or set `WALLETCONNECT_PROJECT_ID`. No restart is needed for the file. In the
Reown dashboard, add the origins you serve from (e.g. `localhost:5001`) to the
domain allowlist. The WalletConnect bundle is loaded only when you use it.

## Anchor a hash

```bash
# Devnet (default, free/test)
node hash/anchor-solana.js --hash "1bfb9b1f8e07f23aaeecbd51427581fb00b83d2b0030d517f5c787efa03e8ff"

# Anchor the hash of a file instead of passing it directly
node hash/anchor-solana.js --file "hash/block#0.txt" --cluster devnet

# Mainnet (real cost, requires --confirm)
node hash/anchor-solana.js --hash "1bfb9b1f..." --cluster mainnet-beta --confirm

# Sign with a connected Ledger instead of a keypair file
node hash/anchor-solana.js --hash "1bfb9b1f..." --cluster mainnet-beta --ledger --confirm

# Sign with a connected Trezor instead of a keypair file
node hash/anchor-solana.js --hash "1bfb9b1f..." --cluster mainnet-beta --trezor --confirm
```

`--file` behavior: if the file's trimmed content already looks like a hex
hash, it's used as-is; otherwise the SHA-256 of the file's contents is
computed and used.

Mainnet always requires the explicit `--confirm` flag — this is a real,
irreversible transaction that costs real SOL (trivial, ~$0.00025/tx in
network fees).

## Verify an anchored transaction

```bash
node hash/anchor-solana.js verify <SIGNATURE> --cluster devnet
```

Prints the confirmed block time (the timestamp proof) and the decoded memo
data, so you can visually confirm it matches your original hash.

## Options

| Flag | Description |
|---|---|
| `--hash <hex>` | Hash string to write on-chain |
| `--file <path>` | Read the hash from a file instead of `--hash` |
| `--cluster <name>` | `devnet` (default) or `mainnet-beta` |
| `--keypair <path>` | Path to a Solana CLI keypair JSON file (default: `$SOLANA_KEYPAIR_PATH` or `~/.config/solana/id.json`) |
| `--ledger` | Sign with a connected Ledger hardware wallet instead of a keypair file (Solana app must be open on the device) |
| `--ledger-path <p>` | BIP-44 derivation path for `--ledger` (default: `44'/501'/0'/0'`) |
| `--trezor` | Sign with a connected Trezor hardware wallet instead of a keypair file |
| `--trezor-path <p>` | BIP-44 derivation path for `--trezor` (default: `m/44'/501'/0'/0'`) |
| `--confirm` | Required to submit to `mainnet-beta` |
| `--help` | Show usage |

### Trezor pairing (Trezor Safe series)

Newer Trezor devices (e.g. Safe 7) use a paired-channel protocol (THP). The
first time you connect, the device shows a pairing request to confirm and a
short numeric code to type back into the terminal. Once paired, credentials
are cached at `~/.config/solana-hash-anchor/trezor-credentials.json` so you
won't need to re-enter a code on most future runs — only device-side
confirmations remain.

## Security

- Never commit a keypair file or seed phrase. `.gitignore` already covers
  `id.json` and common `*keypair*.json` filenames.
- Prefer `--ledger` / `--trezor` for mainnet — the transaction must be
  physically approved on the device screen before it's signed.
- Devnet is the default cluster; mainnet always requires `--confirm`.
