import { readFileSync } from 'fs';

const largeFilePath = new URL('../../../fixtures/large-file.json', import.meta.url);
const json = readFileSync(largeFilePath, 'utf8');

export const largeFile: { bytes: Uint8Array; json: string } = {
  bytes: new TextEncoder().encode(json),
  json,
};
