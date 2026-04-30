import type { JsonListenerV6 } from '../index.js';
import { jsonOverTimeV00 } from './v00-baseline.js';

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
];

export const CHAMPION: Attempt = ATTEMPTS[0]!;
