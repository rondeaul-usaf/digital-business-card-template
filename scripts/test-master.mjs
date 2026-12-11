// Tests for the master library. Made-up data only. Run: node scripts/test-master.mjs
import assert from 'node:assert';
import { putCard, getCard, listCards } from '../lib/store.js';
import { sanitizeCard } from '../lib/schema.js';
import { makeSession } from '../lib/auth.js';
import { newSection } from '../lib/render.js';
import { secHash } from '../lib/master.js';
import * as pub from '../functions/api/public.js';
import * as cardIdx from '../functions/c/[slug]/index.js';
import * as cardsApi from '../functions/api/admin/cards/index.js';
import * as masterApi from '../functions/api/admin/master.js';

class KV { m = new Map();
  async get(k, t) { const v = this.m.get(k); if (!v) return null; return t === 'json' ? JSON.parse(v.v) : v.v; }
  async put(k, v) { this.m.set(k, { v }); }
  async delete(k) { this.m.delete(k); }
  async list({ prefix = '', limit = 1000 } = {}) { const keys = [...this.m.keys()].filter((k) => k.startsWith(prefix)).sort().slice(0, limit).map((name) => ({ name })); return { keys, list_complete: true }; } }
const O = 'https://t.example';
const E = { CARDS: new KV(), ADMIN_PASSCODE: 'pw-123', SESSION_SECRET: 'x'.repeat(32) };
const owner = { 'User-Agent': 'TestClient/1.0', Cookie: 'bc_session=' + (await makeSession(E)) };
const post = (body) => masterApi.onRequestPost({ request: new Request(O + '/api/admin/master', { method: 'POST', body: JSON.stringify(body) }), env: E });
const summary = async () => (await masterApi.onRequestGet({ env: E })).json();

const sec = (id, title, text) => ({ ...newSection(id), title, items: [{ id: 'i' + id, label: text, text: '', url: '', image: '', fields: [], items: [] }] });
// Remove built-in sample cards so the test only sees its own.
for (const c of await listCards(E)) await E.CARDS.delete('card:' + c.slug);
await E.CARDS.put('index', '[]');
await putCard(E, 'wk', { label: 'Work', published: true, sections: [sec('a1', 'Experience', 'Role one'), sec('a2', 'Skills', 'Skill set')] });
await putCard(E, 'js', { label: 'Job search', published: true, sections: [sec('b1', 'Experience', 'Role one'), sec('b2', 'Skills', 'Different skills')] });

// no master yet: add/sync refuse
assert.equal((await post({ action: 'add', slug: 'wk', source: 'x' })).status, 404);
assert.equal((await summary()).exists, false);

// create: same title+content shares one version; different content makes a second version
const before = JSON.stringify((await getCard(E, 'wk')).sections.map((s) => s.items));
assert.equal((await post({ action: 'create' })).status, 201);
assert.equal((await post({ action: 'create' })).status, 409);
const m = await getCard(E, 'master');
assert.equal(m.master, true); assert.equal(m.published, false); assert.equal(m.listed, false);
assert.equal(m.sections.filter((s) => s.title === 'Experience').length, 1, 'identical sections share one version');
assert.equal(m.sections.filter((s) => s.title === 'Skills').length, 2);
assert.equal(m.sections[0].mver, 'Work + Job search');
assert.deepEqual(m.sections.map((s) => s.title), ['Experience', 'Skills', 'Skills'], 'grouped by family');
const wk = await getCard(E, 'wk');
assert.equal(JSON.stringify(wk.sections.map((s) => s.items)), before, 'live card content unchanged by seeding');
assert.ok(wk.sections.every((s) => s.from));
let sm = await summary();
assert.equal(sm.exists, true); assert.ok(sm.items.every((i) => i.status === 'synced'));
assert.equal(sm.families.find((f) => f.title === 'Experience').versions[0].used, 2);

// master is never public: hidden from the list, 404 even for the owner, cannot be made default/published, slug reserved
const list = await (await pub.onRequestGet({ env: E, request: new Request(O + '/api/public', { headers: owner }) })).json();
assert.ok(!list.some((c) => c.slug === 'master'));
assert.equal((await cardIdx.onRequestGet({ request: new Request(O + '/c/master', { headers: owner }), env: E, params: { slug: 'master' }, waitUntil() {} })).status, 404);
await putCard(E, 'master', { ...m, published: true, listed: true, isDefault: true, secretKey: 'abcd1234efgh' });
const m2 = await getCard(E, 'master');
assert.equal(m2.published, false); assert.equal(m2.isDefault, false); assert.equal(m2.secretKey, '');
assert.equal((await cardsApi.onRequestPost({ request: new Request(O + '/x', { method: 'POST', body: JSON.stringify({ slug: 'master' }) }), env: E })).status, 400);
assert.equal(sanitizeCard({ sections: Array.from({ length: 30 }, (_, i) => sec('z' + i, 'T', 'x')) }, 'ab').sections.length, 12);
assert.equal(sanitizeCard({ sections: Array.from({ length: 30 }, (_, i) => sec('z' + i, 'T', 'x')) }, 'master').sections.length, 30);

// master edit -> clean card shows "update", edited card shows "conflict"; nothing changes until approved
const skillsJs = (await getCard(E, 'js')).sections.find((s) => s.title === 'Skills');
const skillsMaster = m2.sections.find((s) => s.id === skillsJs.from.id);
skillsMaster.items[0].label = 'Skill set v2';
await putCard(E, 'master', m2);
sm = await summary();
const st = (slug, title) => sm.items.find((i) => i.slug === slug && i.title === title).status;
assert.equal(st('js', 'Skills'), 'update'); assert.equal(st('wk', 'Experience'), 'synced');
assert.equal((await getCard(E, 'js')).sections.find((s) => s.title === 'Skills').items[0].label, 'Different skills', 'live card untouched');
// local edit on the other card, then master change on the shared Experience version
const wk2 = await getCard(E, 'wk');
wk2.sections[0].items[0].label = 'Role one (my wording)';
await putCard(E, 'wk', wk2);
let sm2 = await summary();
assert.equal(sm2.items.find((i) => i.slug === 'wk' && i.title === 'Experience').status, 'customized');
const m3 = await getCard(E, 'master');
m3.sections[0].items[0].label = 'Role one (new master)';
await putCard(E, 'master', m3);
sm = await summary();
assert.equal(st('wk', 'Experience'), 'conflict'); assert.equal(st('js', 'Experience'), 'update');

// approve: apply keeps card's section id and visibility; keep clears the flag but keeps edits; unlink detaches
const hide = await getCard(E, 'js'); hide.sections.find((s) => s.title === 'Experience').show = false; await putCard(E, 'js', hide);
let r = await (await post({ action: 'sync', slug: 'js', section: 'b1', op: 'apply' })).json();
const jsExp = r.card.sections.find((s) => s.id === 'b1');
assert.equal(jsExp.items[0].label, 'Role one (new master)'); assert.equal(jsExp.show, false);
assert.equal(r.items.find((i) => i.slug === 'js' && i.section === 'b1').status, 'synced');
r = await (await post({ action: 'sync', slug: 'wk', section: 'a1', op: 'keep' })).json();
assert.equal(r.card.sections[0].items[0].label, 'Role one (my wording)');
assert.equal(r.items.find((i) => i.slug === 'wk' && i.section === 'a1').status, 'customized');
r = await (await post({ action: 'sync', slug: 'wk', section: 'a2', op: 'unlink' })).json();
assert.equal(r.card.sections.find((s) => s.id === 'a2').from, undefined);
assert.equal((await post({ action: 'sync', slug: 'wk', section: 'a2', op: 'apply' })).status, 400);

// add from master: copy is linked, has its own id, and hash matches the master version
const src = (await getCard(E, 'master')).sections.find((s) => s.title === 'Skills');
r = await (await post({ action: 'add', slug: 'wk', source: src.id })).json();
const added = r.card.sections.at(-1);
assert.notEqual(added.id, src.id); assert.equal(added.from.id, src.id); assert.equal(secHash(added), secHash(src));
assert.equal(r.items.find((i) => i.slug === 'wk' && i.section === added.id).status, 'synced');
// 12-section cap
const full = await getCard(E, 'wk'); full.sections = Array.from({ length: 12 }, (_, i) => sec('f' + i, 'F', 'x')); await putCard(E, 'wk', full);
assert.equal((await post({ action: 'add', slug: 'wk', source: src.id })).status, 400);
// deleted master version -> orphan
const m4 = await getCard(E, 'master'); m4.sections = m4.sections.filter((s) => s.id !== src.id); await putCard(E, 'master', m4);
sm = await summary();
assert.ok(sm.items.filter((i) => i.source === src.id).every((i) => i.status === 'orphan'));
// duplicating a card keeps links; copying the master as a normal card is ignored
const dup = await (await cardsApi.onRequestPost({ request: new Request(O + '/x', { method: 'POST', body: JSON.stringify({ slug: 'cp', copyFrom: 'master' }) }), env: E })).json();
assert.ok(!dup.master); assert.equal(dup.sections.length, 0);
console.log('MASTER TESTS PASSED');
