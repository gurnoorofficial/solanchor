#!/usr/bin/env node
// Interactive menu for anchoring/verifying hashes on Solana.
// Run with: npm run solana

const readline = require('readline');
const { anchorCommand, verifyCommand } = require('./anchor-solana');

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
rl.on('close', () => process.exit(0));

function ask(query) {
  return new Promise((resolve) => rl.question(query, (answer) => resolve(answer.trim())));
}

async function askRequired(query) {
  let answer = '';
  while (!answer) {
    answer = await ask(query);
    if (!answer) console.log('  (required, try again)');
  }
  return answer;
}

async function anchorDevnet() {
  console.log('\n-- Anchor on devnet (test, free) --');
  const useFile = (await ask('Anchor a (h)ash directly or a (f)ile\'s hash? [h/f]: ')).toLowerCase();
  const args = { cluster: 'devnet', _: [] };
  if (useFile === 'f') {
    args.file = await askRequired('File path: ');
  } else {
    args.hash = await askRequired('Hash to anchor: ');
  }
  const keypair = await ask('Keypair path (blank = default ~/.config/solana/id.json): ');
  if (keypair) args.keypair = keypair;

  await anchorCommand(args);
}

async function anchorMainnetLedger() {
  console.log('\n-- Anchor on mainnet via Ledger (REAL, costs real SOL) --');
  const useFile = (await ask('Anchor a (h)ash directly or a (f)ile\'s hash? [h/f]: ')).toLowerCase();
  const args = { cluster: 'mainnet-beta', ledger: true, confirm: false, _: [] };
  if (useFile === 'f') {
    args.file = await askRequired('File path: ');
  } else {
    args.hash = await askRequired('Hash to anchor: ');
  }

  const sure = await ask('This submits a REAL transaction on mainnet-beta. Type YES to continue: ');
  if (sure !== 'YES') {
    console.log('Cancelled.');
    return;
  }
  args.confirm = true;
  console.log('Approve the transaction on your Ledger device when prompted...');

  await anchorCommand(args);
}

async function anchorMainnetTrezor() {
  console.log('\n-- Anchor on mainnet via Trezor (REAL, costs real SOL) --');
  const useFile = (await ask('Anchor a (h)ash directly or a (f)ile\'s hash? [h/f]: ')).toLowerCase();
  const args = { cluster: 'mainnet-beta', trezor: true, confirm: false, rl, _: [] };
  if (useFile === 'f') {
    args.file = await askRequired('File path: ');
  } else {
    args.hash = await askRequired('Hash to anchor: ');
  }

  const sure = await ask('This submits a REAL transaction on mainnet-beta. Type YES to continue: ');
  if (sure !== 'YES') {
    console.log('Cancelled.');
    return;
  }
  args.confirm = true;
  console.log('Confirm on your Trezor device when prompted...');

  await anchorCommand(args);
}

async function verify() {
  console.log('\n-- Verify an anchored transaction --');
  const signature = await askRequired('Transaction signature: ');
  const clusterChoice = (await ask('Cluster: (1) devnet  (2) mainnet-beta  [1]: ')) || '1';
  const cluster = clusterChoice === '2' ? 'mainnet-beta' : 'devnet';

  await verifyCommand({ cluster, _: ['verify', signature] });
}

async function mainMenu() {
  console.log('\n=== Solana Memo Anchor ===');
  console.log('1) Anchor a hash on devnet (test, free)');
  console.log('2) Anchor a hash on mainnet (real, via Ledger)');
  console.log('3) Anchor a hash on mainnet (real, via Trezor)');
  console.log('4) Verify an anchored transaction');
  console.log('5) Exit');
  const choice = await ask('Choose an option (1-5): ');

  try {
    if (choice === '1') await anchorDevnet();
    else if (choice === '2') await anchorMainnetLedger();
    else if (choice === '3') await anchorMainnetTrezor();
    else if (choice === '4') await verify();
    else if (choice === '5') {
      rl.close();
      return;
    } else {
      console.log('Invalid option.');
    }
  } catch (err) {
    console.error(`Error: ${err.message || err}`);
  }

  await mainMenu();
}

mainMenu().then(() => rl.close());
