// Held-out memory benchmark (research gate). Baseline only by default:
//   node scripts/memory-benchmark.js [--output receipt.json]
// An experimental backend runs only with an explicit research flag and module:
//   node scripts/memory-benchmark.js --research --backend-module ./my-backend.js
// The module must export createBackend() returning { name, ingest?, query }.
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runMemoryBenchmark } from '../src/memory-benchmark.js';

const args = process.argv.slice(2), option = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const research = args.includes('--research'), modulePath = option('--backend-module'), output = option('--output');
if (modulePath && !research) throw new Error('--backend-module requires --research. Experimental memory is off by default.');
const backend = modulePath ? (await import(pathToFileURL(path.resolve(modulePath)).href)).createBackend() : undefined;
const receipt = await runMemoryBenchmark({ backend, research });
const text = JSON.stringify(receipt, null, 2) + '\n';
if (output) await writeFile(output, text, { flag: 'wx' }); else process.stdout.write(text);
const base = receipt.results[0];
console.error(`${base.backend}: recall@${receipt.k} ${base.recallAtK}, precision ${base.precisionAtK}, isolation violations ${base.isolationViolations}, gate ${receipt.gate.decision}`);
