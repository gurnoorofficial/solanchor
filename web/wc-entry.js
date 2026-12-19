// Lazy-loaded Reown AppKit (WalletConnect) module -> web/public/vendor/wc/wc-entry.js (ES module + chunks).
// AppKit's own modal lists every WalletConnect-compatible wallet (search, mobile deep links, QR)
// and auto-detects installed browser wallets. Signing goes through the connected wallet.
import { createAppKit } from '@reown/appkit';
import { SolanaAdapter } from '@reown/appkit-adapter-solana';
import { solana, solanaDevnet } from '@reown/appkit/networks';
import { Transaction } from '@solana/web3.js';

const NETWORKS = { devnet: solanaDevnet, 'mainnet-beta': solana };
let kit;

export function init(projectId, metadata, cluster) {
  if (!kit) {
    kit = createAppKit({
      adapters: [new SolanaAdapter()],
      networks: [solanaDevnet, solana],
      defaultNetwork: NETWORKS[cluster] || solanaDevnet,
      projectId,
      metadata,
      themeMode: 'dark',
      themeVariables: {
        '--w3m-accent': '#9945ff',
        '--w3m-color-mix': '#14f195',
        '--w3m-color-mix-strength': 8,
        '--w3m-border-radius-master': '2px',
        '--w3m-font-family': 'Inter, system-ui, sans-serif',
        '--w3m-z-index': 1000,
      },
      features: { analytics: false, email: false, socials: false, onramp: false, swaps: false, history: false, send: false, receive: false },
      allWallets: 'SHOW',
    });
  }
  return kit;
}

export const useNetwork = (cluster) => kit.switchNetwork(NETWORKS[cluster]);

// Takes the serialized unsigned transaction, returns the serialized signed one.
// (Deserialized with this bundle's own web3.js so AppKit never sees a foreign Transaction class.)
export async function signTransaction(bytes) {
  const provider = kit.getWalletProvider();
  if (!provider || typeof provider.signTransaction !== 'function') throw new Error('The connected wallet cannot sign transactions.');
  const signed = await provider.signTransaction(Transaction.from(bytes));
  return signed.serialize({ requireAllSignatures: false, verifySignatures: false });
}
