// Browser bundle for USB hardware wallets. Built to web/public/vendor/hw.js (global `HW`).
//   Ledger: WebHID (desktop Chrome/Edge/Brave), falling back to WebUSB (Android Chrome).
//   Trezor: Trezor Connect popup (handles WebUSB, PIN and THP pairing for Safe series).
// Both require a secure context (https:// or localhost) and must be started from a click.
import TransportWebHID from '@ledgerhq/hw-transport-webhid';
import TransportWebUSB from '@ledgerhq/hw-transport-webusb';
import Solana from '@ledgerhq/hw-app-solana';
import TrezorConnect from '@trezor/connect-web';

async function openLedgerTransport() {
  if (await TransportWebHID.isSupported()) return TransportWebHID.create();
  if (await TransportWebUSB.isSupported()) return TransportWebUSB.create();
  throw new Error('This browser has no WebHID/WebUSB support. Use Chrome, Edge or Brave.');
}

// Returns { publicKey: Uint8Array(32), sign(message) -> Uint8Array(64), close() }
export async function connectLedger(path) {
  const transport = await openLedgerTransport();
  try {
    const app = new Solana(transport);
    const { address } = await app.getAddress(path);
    return {
      publicKey: new Uint8Array(address),
      sign: async (message) => new Uint8Array((await app.signTransaction(path, Buffer.from(message))).signature),
      close: () => transport.close().catch(() => {}),
    };
  } catch (err) {
    await transport.close().catch(() => {});
    throw err;
  }
}

let trezorReady;
function initTrezor() {
  if (!trezorReady) {
    trezorReady = TrezorConnect.init({
      manifest: { appName: 'SolAnchor', appUrl: location.origin, email: 'anchor@localhost' },
      lazyLoad: true,
    }).catch((err) => { trezorReady = undefined; throw err; });
  }
  return trezorReady;
}

function unwrap(result) {
  if (!result.success) throw new Error(result.payload && result.payload.error ? result.payload.error : 'Trezor request failed');
  return result.payload;
}

// Returns the base58 address for a BIP-44 path such as m/44'/501'/0'/0'
export async function trezorAddress(path) {
  await initTrezor();
  return unwrap(await TrezorConnect.solanaGetAddress({ path, showOnTrezor: false })).address;
}

// serializedTx is the hex of the transaction *message*; returns the hex signature.
export async function trezorSign(path, serializedTx) {
  await initTrezor();
  return unwrap(await TrezorConnect.solanaSignTransaction({ path, serializedTx })).signature;
}
