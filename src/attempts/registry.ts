import type { JsonListenerV6 } from '../index.js';
import { jsonOverTimeV00 } from './v00-baseline.js';
import { jsonOverTimeV01 } from './v01-bulk-scan.js';
import { jsonOverTimeV02 } from './v02-hoist-locals.js';
import { jsonOverTimeV03 } from './v03-inline-dispatch.js';

export type AttemptStatus = 'baseline' | 'pending' | 'won' | 'lost' | 'parked';
export interface Attempt {
  id: string;
  name: string;
  plan: string;
  factory: (emit: JsonListenerV6) => { onChunk(chunk: Uint8Array): void; onDone(): void };
  status: AttemptStatus;
}

export const ATTEMPTS: Attempt[] = [
  { id: 'v00', name: 'baseline (class)', plan: '', factory: jsonOverTimeV00, status: 'baseline' },
  { id: 'v01', name: 'bulk-scan string runs', plan: '01-bulk-scan-string-runs.md', factory: jsonOverTimeV01, status: 'lost' },
  { id: 'v02', name: 'hoist this.* to locals', plan: '02-hoist-this-to-locals.md', factory: jsonOverTimeV02, status: 'lost' },
  { id: 'v03', name: 'inline dispatch into onChunk', plan: '03-inline-dispatch-into-onchunk.md', factory: jsonOverTimeV03, status: 'lost' },
];

export const CHAMPION: Attempt = ATTEMPTS[0]!;
