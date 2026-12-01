import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFrames, segments, mentionPreview, describeEvent, graphLayout, playerUrl } from '../ui/chat.js';
import { autoTitle } from '../src/thread-api.js';

test('stream frames are parsed across chunk boundaries without losing partial data', () => {
  let { frames, rest } = parseFrames('retry: 2000\n\nid: 4\nevent: turn\ndata: {"a":1}\n\n: keepalive\n\nid: 5\ndata: {"b"');
  assert.deepEqual(frames.map(f => [f.id, f.event, f.data]), [['4', 'turn', '{"a":1}']]);
  ({ frames, rest } = parseFrames(rest + ':2}\r\n\r\n'));
  assert.deepEqual(frames.map(f => f.data), ['{"b":2}']);
  assert.equal(rest, '');
});

test('message text splits fenced code from prose and keeps markup as text', () => {
  const parts = segments('Intro <script>alert(1)</script>\n```js\nconst a = 1;\n```\nAfter');
  assert.deepEqual(parts.map(p => p.type), ['text', 'code', 'text']);
  assert.equal(parts[0].text.trim(), 'Intro <script>alert(1)</script>');
  assert.deepEqual([parts[1].lang, parts[1].text], ['js', 'const a = 1;']);
  assert.deepEqual(segments(''), []);
});

test('mention preview mirrors the server: leading agent, later proposals, unknown names refused', () => {
  const agents = ['architect', 'reviewer'];
  assert.deepEqual(mentionPreview('@Reviewer look. Then @architect plan.', agents), { leading: 'reviewer', later: ['architect'], unknown: [] });
  assert.deepEqual(mentionPreview('Ask @ghost and mail a@b.com', agents), { leading: null, later: [], unknown: ['ghost'] });
  assert.deepEqual(mentionPreview('plain question', agents), { leading: null, later: [], unknown: [] });
  assert.equal(describeEvent({ type: 'tool-dispatch', name: 'run_command', granted: false }), 'run_command: not granted to this agent');
  assert.equal(describeEvent({ type: 'unknown' }), '');
});

test('run graph layout draws a reply tree from recorded nodes, indenting children and bounding size', () => {
  const nodes = [
    { id: 'r', kind: 'turn', label: 'architect reply', state: 'executed' },
    { id: 'r:1', kind: 'tool', label: 'search_web', state: 'executed' },
    { id: 'r:2', kind: 'tool', label: 'fetch_web_source', state: 'blocked' },
    { id: 'r:source:s', kind: 'source', label: 'Guide', state: 'verified' },
    { id: 'r:proposal:reviewer', kind: 'handoff', label: 'Proposed: reviewer', state: 'inferred' },
    { id: 'c', kind: 'turn', label: 'reviewer reply', state: 'executed' },
    { id: 'c:1', kind: 'tool', label: 'read_file', state: 'executed' },
    { id: 'other', kind: 'turn', label: 'unrelated reply', state: 'executed' },
  ];
  const edges = [['r', 'r:1', 'dispatch'], ['r', 'r:2', 'dispatch'], ['r', 'r:source:s', 'evidence'], ['r', 'r:proposal:reviewer', 'proposal'], ['r', 'c', 'handoff'], ['c', 'c:1', 'dispatch'], ['ghost', 'r', 'handoff']]
    .map(([from, to, relation]) => ({ from, to, relation }));
  const layout = graphLayout(nodes, edges, 'r');
  assert.deepEqual(layout.items.map(i => i.node.id), ['r', 'r:1', 'r:2', 'r:source:s', 'r:proposal:reviewer', 'c', 'c:1']);
  assert.deepEqual(layout.items.map(i => i.x), [8, 26, 26, 26, 26, 26, 44]);
  assert.ok(layout.items.every((item, index) => index === 0 || item.y > layout.items[index - 1].y));
  assert.equal(layout.links.length, 6);
  assert.equal(layout.links.find(l => l.to.node.id === 'r:proposal:reviewer').relation, 'proposal');
  assert.equal(layout.hidden, 0);
  assert.equal(layout.height, layout.items.at(-1).y + 44 + 8);
  const small = graphLayout(nodes, edges, 'r', { limit: 3 });
  assert.equal(small.items.length, 3);
  assert.equal(small.hidden, 4);
  assert.ok(small.links.every(l => small.items.includes(l.from) && small.items.includes(l.to)));
  assert.deepEqual(graphLayout(nodes, edges, 'missing'), { items: [], links: [], width: 320, height: 0, hidden: 0 });
});

test('video players load only from validated ids on checked records', () => {
  const youtube = { kind: 'video', provider: 'youtube', videoId: 'jNQXAC9IVRw', verification: 'metadata-verified' };
  assert.equal(playerUrl(youtube), 'https://www.youtube-nocookie.com/embed/jNQXAC9IVRw?rel=0');
  assert.equal(playerUrl({ ...youtube, verification: 'unavailable' }), null);
  assert.equal(playerUrl({ ...youtube, videoId: 'jNQXAC9IVRw"><script>' }), null);
  assert.equal(playerUrl({ kind: 'video', provider: 'vimeo', videoId: '76979871', verification: 'metadata-verified' }), 'https://player.vimeo.com/video/76979871?dnt=1');
  assert.equal(playerUrl({ kind: 'web', url: 'https://example.org' }), null);
});

test('automatic thread titles keep whole words and mark shortening', () => {
  assert.equal(autoTitle('  Short   question? '), 'Short question?');
  const title = autoTitle('@architect How should we add a reversible SQLite migration? Then ask @reviewer to check the plan.');
  assert.equal(title, '@architect How should we add a reversible SQLite migration? Then ask @reviewer…');
  assert.ok(title.length <= 80);
  assert.equal(autoTitle('x'.repeat(120)).length, 80);
});
