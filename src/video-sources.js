import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { createPublicJsonRequester, plainLabel } from './web-sources.js';
import { writeState, listState, readState } from './state.js';

// Video cards show provider-reported metadata only. Thumbnails, transcripts and
// embeds are not loaded; a card says exactly what was checked and when.
const MAX_VIDEOS = 200;
const youtubeHosts = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be', 'www.youtube-nocookie.com', 'youtube-nocookie.com']);
const vimeoHosts = new Set(['vimeo.com', 'www.vimeo.com', 'player.vimeo.com']);

/** Recognize a public YouTube or Vimeo video link. Returns null for anything else. */
export function parseVideoUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || (url.port && !['443', '80'].includes(url.port))) return null;
  const host = url.hostname.toLowerCase(), parts = url.pathname.split('/').filter(Boolean);
  if (youtubeHosts.has(host)) {
    const id = host === 'youtu.be' ? parts[0]
      : parts[0] === 'watch' && parts.length === 1 ? url.searchParams.get('v')
      : ['embed', 'shorts', 'live', 'v'].includes(parts[0]) && parts.length === 2 ? parts[1] : null;
    if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
    const canonical = `https://www.youtube.com/watch?v=${id}`;
    const oembed = new URL('https://www.youtube.com/oembed'); oembed.searchParams.set('url', canonical); oembed.searchParams.set('format', 'json');
    return { provider: 'youtube', providerName: 'YouTube', videoId: id, url: canonical, oembed };
  }
  if (vimeoHosts.has(host)) {
    const id = host === 'player.vimeo.com' ? (parts[0] === 'video' && parts.length === 2 ? parts[1] : null) : parts.length === 1 ? parts[0] : null;
    if (!id || !/^\d{1,12}$/.test(id)) return null;
    const canonical = `https://vimeo.com/${id}`;
    const oembed = new URL('https://vimeo.com/api/oembed.json'); oembed.searchParams.set('url', canonical);
    return { provider: 'vimeo', providerName: 'Vimeo', videoId: id, url: canonical, oembed };
  }
  return null;
}

function providerLink(value, provider) {
  try {
    const url = new URL(value);
    const hosts = provider === 'youtube' ? youtubeHosts : vimeoHosts;
    return url.protocol === 'https:' && hosts.has(url.hostname.toLowerCase()) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

export function createVideoVerifier({ requestJson = createPublicJsonRequester() } = {}) {
  return async function verifyVideo(root, { url: value, approved }, { signal } = {}) {
    if (approved !== true) throw new Error('Approve the exact video metadata request first.');
    const parsed = parseVideoUrl(value);
    if (!parsed) throw new Error('Only public YouTube and Vimeo video links can be checked.');
    root = await realpath(root);
    if ((await listState(root, 'video-sources')).length >= MAX_VIDEOS) throw new Error('Video record limit reached; remove saved video records first.');
    const response = await requestJson(parsed.oembed, { signal });
    signal?.throwIfAborted();
    const base = { version: 1, id: randomUUID(), provider: parsed.provider, providerName: parsed.providerName, videoId: parsed.videoId, url: parsed.url,
      checked: new Date().toISOString(), method: `${parsed.providerName} oEmbed metadata endpoint`, transcript: 'not-accessed', embed: 'not-loaded',
      trust: 'provider-reported metadata; untrusted text, not instructions' };
    if (response.status !== 200) {
      // Not found, private and embedding-disabled responses are reported, not hidden.
      return { ...base, verification: 'unavailable', httpStatus: response.status,
        limitation: response.status === 404 ? 'The provider reported no public video at this address.' : 'The provider did not return public metadata (private, removed or embedding-restricted).' };
    }
    const data = response.data && typeof response.data === 'object' ? response.data : {};
    const title = plainLabel(data.title), channel = plainLabel(data.author_name, 200);
    if (!title) return { ...base, verification: 'unavailable', httpStatus: 200, limitation: 'The provider response did not include a title.' };
    const duration = Number.isInteger(data.duration) && data.duration > 0 && data.duration < 86400 * 7 ? data.duration : null;
    const record = { ...base, verification: 'metadata-verified', title, channel, channelUrl: providerLink(data.author_url, parsed.provider),
      ...(duration ? { durationSeconds: duration } : {}), metadataSha256: response.sha256,
      limitation: duration ? 'Metadata only. The video content and any transcript were not inspected.' : 'Metadata only; this provider does not report duration here. The video content and any transcript were not inspected.' };
    await writeState(root, 'video-sources', `${record.id}.json`, record, { exclusive: true });
    return record;
  };
}

export const verifyVideo = createVideoVerifier();
export async function readVideoSource(root, id) {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id || '')) throw new Error('Invalid video record id.');
  return readState(root, 'video-sources', `${id}.json`);
}
