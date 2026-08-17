#!/usr/bin/env node
// Anchor a hash on Solana via the SPL Memo program (timestamp proof),
// and verify a previously anchored transaction.
//
// Usage:
//   node hash/anchor-solana.js --hash <hex> [--cluster devnet|mainnet-beta] [--keypair <path>] [--confirm]
//   node hash/anchor-solana.js --file <path> [--cluster devnet|mainnet-beta] [--keypair <path>] [--confirm]
//   node hash/anchor-solana.js verify <SIGNATURE> [--cluster devnet|mainnet-beta]

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} = require('@solana/web3.js');

const DEFAULT_LEDGER_PATH = "44'/501'/0'/0'";
const DEFAULT_TREZOR_PATH = "m/44'/501'/0'/0'";
const TREZOR_CREDENTIALS_PATH = path.join(os.homedir(), '.config', 'solana-hash-anchor', 'trezor-credentials.json');

const MEMO_PROGRAM_ID = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');

const CLUSTER_URLS = {
  devnet: 'https://api.devnet.solana.com',
  'mainnet-beta': 'https://api.mainnet-beta.solana.com',
};

const HELP = `
Anchor a hash on Solana (SPL Memo program) as a public timestamp proof.

Usage:
  node hash/anchor-solana.js --hash <hex> [options]
  node hash/anchor-solana.js --file <path> [options]
  node hash/anchor-solana.js verify <SIGNATURE> [--cluster devnet|mainnet-beta]

Options:
  --hash <hex>       Hash string to write on-chain (e.g. SHA-256/Keccak-256 hex digest)
  --file <path>      Read the hash from a file instead of --hash. If the file's
                      trimmed content looks like a hex hash, it is used as-is;
                      otherwise the SHA-256 of the file's contents is computed
                      and used.
  --cluster <name>   devnet (default) or mainnet-beta
  --keypair <path>   Path to a Solana CLI keypair JSON file
                      (default: $SOLANA_KEYPAIR_PATH or ~/.config/solana/id.json)
  --ledger           Sign with a connected Ledger hardware wallet instead of a
                      keypair file (Solana app must be open on the device)
  --ledger-path <p>  BIP-44 derivation path for --ledger (default: ${DEFAULT_LEDGER_PATH})
  --trezor           Sign with a connected Trezor hardware wallet instead of a
                      keypair file (first use requires on-device pairing)
  --trezor-path <p>  BIP-44 derivation path for --trezor (default: ${DEFAULT_TREZOR_PATH})
  --confirm          Required to actually submit to mainnet-beta (costs real SOL)
  --help             Show this help

Examples:
  node hash/anchor-solana.js --hash "1bfb9b1f8e07f23aaeecbd51427581fb00b83d2b0030d517f5c787efa03e8ff"
  node hash/anchor-solana.js --hash "1bfb9b1f..." --cluster mainnet-beta --confirm
  node hash/anchor-solana.js --file "hash/block#0.txt" --cluster devnet
  node hash/anchor-solana.js --hash "1bfb9b1f..." --cluster mainnet-beta --ledger --confirm
  node hash/anchor-solana.js --hash "1bfb9b1f..." --cluster mainnet-beta --trezor --confirm
  node hash/anchor-solana.js verify <SIGNATURE> --cluster devnet
`;

function parseArgs(argv) {
  const args = { _: [] };
  const boolFlags = new Set(['confirm', 'help', 'ledger', 'trezor']);
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      if (boolFlags.has(key)) {
        args[key] = true;
      } else {
        args[key] = argv[++i];
      }
    } else {
      args._.push(token);
    }
  }
  return args;
}

function fail(message) {
  throw new Error(message);
}

function resolveKeypairPath(explicitPath) {
  const raw = explicitPath || process.env.SOLANA_KEYPAIR_PATH || path.join(os.homedir(), '.config', 'solana', 'id.json');
  return raw.startsWith('~') ? path.join(os.homedir(), raw.slice(1)) : raw;
}

function loadKeypair(explicitPath) {
  const resolved = resolveKeypairPath(explicitPath);
  if (!fs.existsSync(resolved)) {
    fail(
      `Keypair file not found at ${resolved}.\n` +
      `Generate one with 'solana-keygen new' or pass --keypair <path> / set SOLANA_KEYPAIR_PATH.`
    );
  }
  let secret;
  try {
    secret = JSON.parse(fs.readFileSync(resolved, 'utf-8'));
  } catch (err) {
    fail(`Could not parse keypair file at ${resolved}: ${err.message}`);
  }
  return Keypair.fromSecretKey(Uint8Array.from(secret));
}

async function signWithLedger(transaction, ledgerPath) {
  const TransportNodeHid = require('@ledgerhq/hw-transport-node-hid').default;
  const Solana = require('@ledgerhq/hw-app-solana').default;

  const transport = await TransportNodeHid.create();
  const solana = new Solana(transport);
  try {
    const { address } = await solana.getAddress(ledgerPath);
    const publicKey = new PublicKey(address);
    transaction.feePayer = publicKey;

    console.log(`Ledger address (${ledgerPath}): ${publicKey.toBase58()}`);
    console.log('Confirm the transaction on your Ledger device screen...');

    const { signature } = await solana.signTransaction(ledgerPath, transaction.serializeMessage());
    transaction.addSignature(publicKey, signature);
    return transaction;
  } finally {
    await transport.close();
  }
}

function loadTrezorPairingState() {
  try {
    const state = JSON.parse(fs.readFileSync(TREZOR_CREDENTIALS_PATH, 'utf-8'));
    return { staticKey: state.staticKey, credentials: state.credentials || [] };
  } catch {
    return { staticKey: undefined, credentials: [] };
  }
}

function saveTrezorPairingState(state) {
  fs.mkdirSync(path.dirname(TREZOR_CREDENTIALS_PATH), { recursive: true });
  fs.writeFileSync(TREZOR_CREDENTIALS_PATH, JSON.stringify(state, null, 2));
}

async function signWithTrezor(transaction, trezorPath, externalRl) {
  const TrezorConnect = require('@trezor/connect').default;
  const rl = externalRl || require('readline').createInterface({ input: process.stdin, output: process.stdout });
  const ask = (query) => new Promise((resolve) => rl.question(query, (answer) => resolve(answer.trim())));

  // A saved host staticKey lets the device recognize this host as the same
  // one it paired with before, so the cached credential is actually honored
  // instead of forcing a fresh CodeEntry pairing on every run.
  let { staticKey, credentials } = loadTrezorPairingState();

  TrezorConnect.on('UI_EVENT', async (event) => {
    if (event.type === 'ui-request_confirmation') {
      TrezorConnect.uiResponse({ type: 'ui-receive_confirmation', payload: true, requestId: event.requestId });
    }
    if (event.type === 'ui-request_thp_pairing') {
      console.log('Confirm pairing on your Trezor device, then enter the code it shows.');
      const tag = await ask('Pairing code: ');
      TrezorConnect.uiResponse({ type: 'ui-receive_thp_pairing_tag', payload: { tag }, requestId: event.requestId });
    }
    if (event.type === 'ui-button') {
      console.log(`Confirm on your Trezor device (${event.payload.name})...`);
    }
  });

  TrezorConnect.on('DEVICE_EVENT', (event) => {
    if (event.type === 'device-thp_credentials_changed') {
      const kept = credentials.filter(
        (c) => c.trezor_static_public_key !== event.payload.credentials.trezor_static_public_key
      );
      credentials = [...kept, event.payload.credentials];
      staticKey = event.payload.staticKey || staticKey;
      saveTrezorPairingState({ staticKey, credentials });
    }
  });

  await TrezorConnect.init({
    manifest: { appName: 'solana-hash-anchor', appUrl: 'https://github.com', email: 'anchor@localhost' },
    transports: ['NodeUsbTransport'],
    debug: false,
    popup: false,
    lazyLoad: false,
    transportReconnect: false,
    pendingTransportEvent: false,
    thp: {
      appName: 'solana-hash-anchor',
      hostName: 'localhost',
      staticKey,
      knownCredentials: credentials,
      pairingMethods: ['CodeEntry'],
    },
  });

  try {
    const addressResult = await TrezorConnect.solanaGetAddress({ path: trezorPath });
    if (!addressResult.success) {
      fail(`Trezor getAddress failed: ${addressResult.payload.error}`);
    }
    const publicKey = new PublicKey(addressResult.payload.address);
    transaction.feePayer = publicKey;

    console.log(`Trezor address (${trezorPath}): ${publicKey.toBase58()}`);
    console.log('Confirm the transaction on your Trezor device screen...');

    const serializedTx = transaction.serializeMessage().toString('hex');
    const signResult = await TrezorConnect.solanaSignTransaction({ path: trezorPath, serializedTx });
    if (!signResult.success) {
      fail(`Trezor signTransaction failed: ${signResult.payload.error}`);
    }
    transaction.addSignature(publicKey, Buffer.from(signResult.payload.signature, 'hex'));
    return transaction;
  } finally {
    if (!externalRl) rl.close();
    TrezorConnect.dispose();
  }
}

function resolveClusterUrl(cluster) {
  const url = CLUSTER_URLS[cluster];
  if (!url) {
    fail(`Unknown cluster "${cluster}". Use "devnet" or "mainnet-beta".`);
  }
  return url;
}

function explorerLink(signature, cluster) {
  const base = `https://explorer.solana.com/tx/${signature}`;
  return cluster === 'devnet' ? `${base}?cluster=devnet` : base;
}

function resolveHashString(args) {
  if (args.hash) {
    return args.hash.trim();
  }
  if (args.file) {
    if (!fs.existsSync(args.file)) {
      fail(`File not found: ${args.file}`);
    }
    const raw = fs.readFileSync(args.file);
    const trimmed = raw.toString('utf-8').trim();
    const looksLikeHex = /^[0-9a-fA-F]{16,128}$/.test(trimmed) && trimmed.length % 2 === 0;
    if (looksLikeHex) {
      console.log(`Using hash read from file: ${trimmed}`);
      return trimmed;
    }
    const computed = crypto.createHash('sha256').update(raw).digest('hex');
    console.log(`File content is not a hex hash; computed SHA-256 of "${args.file}": ${computed}`);
    return computed;
  }
  fail('Provide a hash to anchor via --hash <hex> or --file <path>.');
}

function extractMemoFromLogs(tx) {
  const logs = tx.meta && tx.meta.logMessages;
  if (!logs) return null;
  for (const line of logs) {
    const match = line.match(/Program log: Memo \(len \d+\): "(.*)"/);
    if (match) return match[1];
  }
  return null;
}

async function anchorCommand(args) {
  const cluster = args.cluster || 'devnet';
  const clusterUrl = resolveClusterUrl(cluster);
  const hashString = resolveHashString(args);

  if (cluster === 'mainnet-beta' && !args.confirm) {
    fail(
      'Refusing to submit to mainnet-beta without --confirm.\n' +
      'This costs real SOL (trivial, ~$0.00025/tx) but is irreversible. ' +
      'Re-run with --confirm once you are sure.'
    );
  }

  const connection = new Connection(clusterUrl, 'confirmed');

  const instruction = new TransactionInstruction({
    keys: [],
    programId: MEMO_PROGRAM_ID,
    data: Buffer.from(hashString, 'utf-8'),
  });
  const transaction = new Transaction().add(instruction);

  console.log(`Anchoring hash on ${cluster}...`);

  let signature;
  if (args.ledger) {
    const ledgerPath = args['ledger-path'] || DEFAULT_LEDGER_PATH;
    const { blockhash } = await connection.getLatestBlockhash('confirmed');
    transaction.recentBlockhash = blockhash;
    await signWithLedger(transaction, ledgerPath);
    signature = await connection.sendRawTransaction(transaction.serialize());
    await connection.confirmTransaction(signature, 'confirmed');
  } else if (args.trezor) {
    const trezorPath = args['trezor-path'] || DEFAULT_TREZOR_PATH;
    const { blockhash } = await connection.getLatestBlockhash('confirmed');
    transaction.recentBlockhash = blockhash;
    await signWithTrezor(transaction, trezorPath, args.rl);
    signature = await connection.sendRawTransaction(transaction.serialize());
    await connection.confirmTransaction(signature, 'confirmed');
  } else {
    const keypair = loadKeypair(args.keypair);
    signature = await sendAndConfirmTransaction(connection, transaction, [keypair]);
  }

  console.log(`hash        ${hashString}`);
  console.log(`signature   ${signature}`);
  console.log(`explorer    ${explorerLink(signature, cluster)}`);
}

async function verifyCommand(args) {
  const signature = args._[1];
  if (!signature) {
    fail('verify requires a transaction signature: node hash/anchor-solana.js verify <SIGNATURE>');
  }
  const cluster = args.cluster || 'devnet';
  const clusterUrl = resolveClusterUrl(cluster);
  const connection = new Connection(clusterUrl, 'confirmed');

  const tx = await connection.getTransaction(signature, {
    commitment: 'confirmed',
    maxSupportedTransactionVersion: 0,
  });
  if (!tx) {
    fail(`Transaction not found on ${cluster}: ${signature}`);
  }

  const blockTime = tx.blockTime;
  const timestamp = blockTime ? new Date(blockTime * 1000).toISOString() : 'unknown';
  const memo = extractMemoFromLogs(tx);

  console.log(`signature   ${signature}`);
  console.log(`cluster     ${cluster}`);
  console.log(`blockTime   ${timestamp} (unix ${blockTime})`);
  console.log(`memo        ${memo !== null ? memo : '(not found in transaction logs)'}`);
  console.log(`explorer    ${explorerLink(signature, cluster)}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.help || (args._.length === 0 && !args.hash && !args.file)) {
    console.log(HELP);
    return;
  }

  if (args._[0] === 'verify') {
    await verifyCommand(args);
    return;
  }

  await anchorCommand(args);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`Error: ${err.message || err}`);
    process.exit(1);
  });
}

module.exports = { anchorCommand, verifyCommand, fail };
