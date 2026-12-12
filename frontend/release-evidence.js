import { readStoreValue, writeStoreValue } from './workbench-storage.js';

const RECEIPTS = 'release-verify-desk:public-receipts';
const RELEASE_ROWS = 'release-verify-desk:entries';

export function readRecords(key) {
  const value = readStoreValue(key);
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

export function availableReleases() {
  const records = readStoreValue(RELEASE_ROWS);
  return new Set((records?.release ?? []).map(row => row['发布版本']).filter(Boolean));
}

export function readReceipts() {
  return readRecords(RECEIPTS);
}

export function issueReceipt(manifest) {
  const { version, buildId, files } = manifest;
  const receipt = { version, buildId, publishedFiles: files.length, issuedAt: new Date().toISOString() };
  writeStoreValue(RECEIPTS, { ...readReceipts(), [version]: receipt });
  return receipt;
}

export function downloadReceipt(receipt) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(new Blob([JSON.stringify(receipt, null, 2)], { type: 'application/json' }));
  link.href = url;
  link.download = `release-${receipt.version}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
