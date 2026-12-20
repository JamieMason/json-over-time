import type { JsonListenerV6 } from '../index.js';
import { jsonOverTimeV00 } from './v00-baseline.js';
import { jsonOverTimeV01 } from './v01-bulk-scan.js';
import { jsonOverTimeV02 } from './v02-hoist-locals.js';
import { jsonOverTimeV03 } from './v03-inline-dispatch.js';
import { jsonOverTimeV04 } from './v04-unroll-on-baseline.js';
import { jsonOverTimeV05 } from './v05-unroll-on-bulk-scan.js';
import { jsonOverTimeV06 } from './v06-skip-textdecoder-ascii.js';
import { jsonOverTimeV07 } from './v07-cheaper-path.js';
import { jsonOverTimeV08 } from './v08-minor-opts.js';
import { jsonOverTimeV09 } from './v09-byte-class.js';
import { jsonOverTimeV10 } from './v10-arity-shape.js';
import { jsonOverTimeV11 } from './v11-combine-v07-v10.js';
import { jsonOverTimeV12 } from './v12-specialised-classes.js';
import { jsonOverTimeV13 } from './v13-hand-rolled-number.js';
import { jsonOverTimeV14 } from './v14-inline-number-dispatch.js';
import { jsonOverTimeV16 } from './v16-intern-key-decode-cache.js';
import { jsonOverTimeV17 } from './v17-cheap-number-decode.js';
import { jsonOverTimeV18 } from './v18-intern-string-values.js';
import { jsonOverTimeV19 } from './v19-value-intern-arena.js';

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
  {
    id: 'v01',
    name: 'bulk-scan string runs',
    plan: '01-bulk-scan-string-runs.md',
    factory: jsonOverTimeV01,
    status: 'lost',
  },
  {
    id: 'v02',
    name: 'hoist this.* to locals',
    plan: '02-hoist-this-to-locals.md',
    factory: jsonOverTimeV02,
    status: 'lost',
  },
  {
    id: 'v03',
    name: 'inline dispatch into onChunk',
    plan: '03-inline-dispatch-into-onchunk.md',
    factory: jsonOverTimeV03,
    status: 'lost',
  },
  {
    id: 'v04',
    name: 'unroll onChunk on baseline',
    plan: '04-loop-unrolling.md',
    factory: jsonOverTimeV04,
    status: 'lost',
  },
  {
    id: 'v05',
    name: 'unroll structural path on bulk-scan',
    plan: '04-loop-unrolling.md',
    factory: jsonOverTimeV05,
    status: 'lost',
  },
  {
    id: 'v06',
    name: 'skip TextDecoder on ASCII',
    plan: '05-skip-textdecoder-ascii.md',
    factory: jsonOverTimeV06,
    status: 'lost',
  },
  {
    id: 'v07',
    name: 'cached path prefix',
    plan: '06-cheaper-path-construction.md',
    factory: jsonOverTimeV07,
    status: 'lost',
  },
  {
    id: 'v08',
    name: 'drop throwaway frame allocation',
    plan: '07-minor-optimizations.md',
    factory: jsonOverTimeV08,
    status: 'lost',
  },
  {
    id: 'v09',
    name: 'byte-classification table',
    plan: '08-byte-classification-table.md',
    factory: jsonOverTimeV09,
    status: 'lost',
  },
  {
    id: 'v10',
    name: 'arity detection + path-skip',
    plan: '10-callback-arity-and-shape.md',
    factory: jsonOverTimeV10,
    status: 'won',
  },
  {
    id: 'v11',
    name: 'arity skip + cached path prefix',
    plan: '11-combine-v07-v10.md',
    factory: jsonOverTimeV11,
    status: 'lost',
  },
  {
    id: 'v12',
    name: 'specialised classes per arity',
    plan: '12-specialised-classes-per-arity.md',
    factory: jsonOverTimeV12,
    status: 'lost',
  },
  {
    id: 'v13',
    name: 'hand-rolled byte→number parser',
    plan: '13-hand-rolled-number-parser.md',
    factory: jsonOverTimeV13,
    status: 'parked',
  },
  {
    id: 'v14',
    name: 'inline processNumber into dispatch',
    plan: '14-inline-processNumber-into-dispatch.md',
    factory: jsonOverTimeV14,
    status: 'lost',
  },
  {
    id: 'v16',
    name: 'byte-keyed key-intern cache',
    plan: '16-intern-key-decode-cache.md',
    factory: jsonOverTimeV16,
    status: 'won',
  },
  {
    id: 'v17',
    name: 'cheap number decode',
    plan: '17-cheap-number-decode.md',
    factory: jsonOverTimeV17,
    status: 'won',
  },
  {
    id: 'v18',
    name: 'direct-mapped string-value intern',
    plan: '18-intern-string-values.md',
    factory: jsonOverTimeV18,
    status: 'parked',
  },
  {
    id: 'v19',
    name: 'value intern + arena + adaptive',
    plan: '18-intern-string-values.md',
    factory: jsonOverTimeV19,
    status: 'won',
  },
];

export const CHAMPION: Attempt = ATTEMPTS[18]!;
