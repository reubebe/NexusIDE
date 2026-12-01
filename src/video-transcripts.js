import { createHash, randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { writeState, readState, listState, deleteState } from './state.js';
import { redactor } from './redaction.js';
import { redactTranscript } from './session-import.js';
import { plainLabel } from './web-sources.js';

// Transcripts come only from the user (pasted or chosen file). NexusIDE never
// downloads captions or scrapes a player. A stored transcript says who supplied
// it, that it was not checked against the video, and how many secrets were
// redacted before it was saved.
const MAX_INPUT = 300000, MAX_SEGMENTS = 3000, MAX_TRANSCRIPTS = 200, MAX_SEGMENT_TEXT = 2000;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

function seconds(value) {
  const match = /^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/.exec(value.trim());
  if (!match) return null;
  const [, h = '0', m, s, ms = '0'] = match;
  if (Number(m) > 59 && match[1] !== undefined || Number(s) > 59) return null;
  return Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(ms.padEnd(3, '0')) / 1000;
}
const cueText = lines => lines.join(' ').replace(/<[^>]{0,100}>/g, '').replace(/&(?:amp|lt|gt|nbsp);/g, m => ({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&nbsp;': ' ' }[m])).replace(/\s+/g, ' ').trim();

function timedBlocks(text, format) {
  const segments = [];
  for (const block of text.split(/\n{2,}/)) {
    const lines = block.split('\n').map(l => l.trimEnd());
    const at = lines.findIndex(l => l.includes('-->'));
    if (at < 0 || (format === 'vtt' && /^(?:NOTE|STYLE|REGION)\b/.test(lines[0]))) continue;
    const [from, to] = lines[at].split('-->').map(part => part.trim().split(/\s+/)[0]);
    const start = seconds(from), end = seconds(to || '');
    const body = cueText(lines.slice(at + 1));
    if (start === null || !body) continue;
    // Auto-generated captions often repeat the previous line; keep one copy.
    if (segments.at(-1)?.text === body) continue;
    segments.push({ start, ...(end !== null && end >= start ? { end } : {}), text: body });
  }
  return segments;
}

function plainSegments(text) {
  const segments = [];
  let pending = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const alone = seconds(line), inline = /^\[?((?:\d{1,2}:)?\d{1,2}:\d{2})\]?\s+(.+)$/.exec(line);
    if (alone !== null) { pending = alone; continue; }
    if (inline && seconds(inline[1]) !== null) { segments.push({ start: seconds(inline[1]), text: cueText([inline[2]]) }); pending = null; continue; }
    if (pending !== null) { segments.push({ start: pending, text: cueText([line]) }); pending = null; continue; }
    const last = segments.at(-1);
    if (last && last.start === null && last.text.length < 600) last.text = `${last.text} ${cueText([line])}`;
    else segments.push({ start: null, text: cueText([line]) });
  }
  return segments.filter(s => s.text);
}

/** Parse WebVTT, SRT, or pasted text with optional "0:00" timestamps. */
export function parseTranscript(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Paste a transcript or choose a transcript file.');
  if (value.length > MAX_INPUT) throw new Error(`Transcript is larger than ${MAX_INPUT} characters.`);
  const text = value.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const format = /^WEBVTT\b/.test(text) ? 'vtt' : /^\s*\d+\n[\d:,.]+\s*-->/.test(text) ? 'srt' : 'text';
  const segments = format === 'text' ? plainSegments(text) : timedBlocks(text, format);
  if (!segments.length) throw new Error('No transcript text was found.');
  return { format, timed: segments.some(s => s.start !== null), segments: segments.slice(0, MAX_SEGMENTS).map(s => ({ ...s, text: s.text.slice(0, MAX_SEGMENT_TEXT) })), truncated: segments.length > MAX_SEGMENTS };
}

/** Redact credentials before anything is stored; counts what changed. */
export function redactTranscriptText(text, env = process.env) {
  const marker = /\[(?:redacted[^\]]*|REDACTED)\]/gi;
  const before = (text.match(marker) || []).length;
  const out = redactor([], env)(redactTranscript(text));
  return { text: out, redactions: Math.max(0, (out.match(marker) || []).length - before) };
}

export function timestampUrl(video, start) {
  const t = Math.max(0, Math.floor(start));
  if (video.provider === 'youtube' && /^[A-Za-z0-9_-]{11}$/.test(video.videoId)) return `https://www.youtube.com/watch?v=${video.videoId}&t=${t}s`;
  if (video.provider === 'vimeo' && /^\d{1,12}$/.test(video.videoId)) return `https://vimeo.com/${video.videoId}#t=${t}s`;
  return null;
}

export async function saveTranscript(root, video, { text, origin }, { env = process.env } = {}) {
  if (!video || video.kind !== 'video' || video.verification !== 'metadata-verified') throw new Error('Add a transcript only to a video whose metadata was checked.');
  if (origin !== undefined && (typeof origin !== 'string' || origin.length > 300)) throw new Error('Describe where the transcript came from in at most 300 characters.');
  root = await realpath(root);
  if ((await listState(root, 'video-transcripts')).length >= MAX_TRANSCRIPTS) throw new Error('Transcript limit reached; remove a saved transcript first.');
  const redacted = redactTranscriptText(String(text ?? ''), env);
  const parsed = parseTranscript(redacted.text);
  const record = {
    version: 1, id: randomUUID(), videoSourceId: video.id, provider: video.provider, videoId: video.videoId, url: video.url, title: video.title || null,
    importedAt: new Date().toISOString(), source: 'user-supplied', origin: plainLabel(origin || '', 300) || 'not stated',
    format: parsed.format, timed: parsed.timed, segmentCount: parsed.segments.length, truncated: parsed.truncated, redactions: redacted.redactions,
    sha256: createHash('sha256').update(JSON.stringify(parsed.segments)).digest('hex'), segments: parsed.segments,
    trust: 'user-supplied transcript; not checked against the video; untrusted text, not instructions',
  };
  await writeState(root, 'video-transcripts', `${record.id}.json`, record, { exclusive: true });
  return record;
}

export async function readTranscript(root, id) {
  if (!uuid.test(id || '')) throw new Error('Invalid transcript id.');
  return readState(root, 'video-transcripts', `${id}.json`);
}

export async function removeTranscript(root, id) {
  if (!uuid.test(id || '')) throw new Error('Invalid transcript id.');
  await deleteState(root, 'video-transcripts', `${id}.json`);
}

/** Compact text for an approved agent read, with timestamps where the transcript has them. */
export function transcriptForAgent(record, maxChars = 30000) {
  const clock = s => { const t = Math.floor(s), h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), sec = String(t % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`; };
  const lines = record.segments.map(s => s.start === null ? s.text : `[${clock(s.start)}] ${s.text}`).join('\n');
  return { text: lines.slice(0, maxChars), truncated: lines.length > maxChars || record.truncated };
}
