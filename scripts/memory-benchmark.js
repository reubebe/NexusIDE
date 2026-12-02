// Held-out memory benchmark (research gate). Keyword baseline only by default:
//   node scripts/memory-benchmark.js [--output receipt.json]
// Add the hybrid baseline with a local embedding endpoint (loopback only):
//   node scripts/memory-benchmark.js --embeddings-model nomic-embed-text [--embeddings-url http://127.0.0.1:11434/api/embed]
// An experimental backend runs only with an explicit research flag and module:
//   node scripts/memory-benchmark.js --research --backend-module ./my-backend.js
// The module must export createBackend() returning { name, ingest?, query }.
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runMemoryBenchmark } from '../src/memory-benchmark.js';

const args = process.argv.slice(2), option = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const research = args.includes('--research'), modulePath = option('--backend-module'), output = option('--output');
const embeddingsModel = option('--embeddings-model'), embeddings = embeddingsModel ? { model: embeddingsModel, url: option('--embeddings-url') || 'http://127.0.0.1:11434/api/embed' } : undefined;
if (modulePath && !research) throw new Error('--backend-module requires --research. Experimental memory is off by default.');
const backend = modulePath ? (await import(pathToFileURL(path.resolve(modulePath)).href)).createBackend() : undefined;
const receipt = await runMemoryBenchmark({ backend, research, embeddings });
const text = JSON.stringify(receipt, null, 2) + '\n';
if (output) await writeFile(output, text, { flag: 'wx' }); else process.stdout.write(text);
for (const arm of receipt.results) console.error(arm.unavailable ? `${arm.backend}: not run (${arm.unavailable})` : `${arm.backend}: recall@${receipt.k} ${arm.recallAtK}, precision ${arm.precisionAtK}, ${arm.casesComplete}/${arm.cases} cases, isolation violations ${arm.isolationViolations}, p50 ${arm.latencyMs.p50} ms`);
console.error(`gate: ${receipt.gate.decision}`);
