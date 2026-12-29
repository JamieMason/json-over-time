import { readFileSync } from 'node:fs';
import { consume, measure, methods, type Trial } from './measure.js';

const trial: Trial = JSON.parse(readFileSync(0, 'utf8'));
// Initialise Node's fetch globals and both consumers before starting the clock.
// Never read the measured file during warmup or reuse a process for a second run.
for (const method of methods) await consume(new Response('[{"id":"0"}]'), method, () => {});
console.log(JSON.stringify(await measure(trial)));
