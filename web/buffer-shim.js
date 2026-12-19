// esbuild --inject shim: the Ledger/Trezor libraries expect Node's Buffer/process globals.
export { Buffer } from 'buffer';
export const process = {
  env: {},
  browser: true,
  version: '',
  versions: {},
  platform: 'browser',
  nextTick: (fn, ...args) => queueMicrotask(() => fn(...args)),
};
