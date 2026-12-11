// Master library: one hidden card (slug "master") holds every section you reuse.
// Sections that share a title are versions of one family; each version has a name (mver).
// A card's section may remember where it came from: from = { id: <master section id>, base: <hash when last synced> }.
// Nothing is ever pushed to a live card automatically: the editor shows "update available" and you approve it.
import { EMPTY_CARD, normalizeSection } from './render.js';

export const MASTER_SLUG = 'master';
export const MAX_CARD_SECTIONS = 12;
export const MAX_MASTER_SECTIONS = 60;

// Stable text for a value: sorted keys, and any "id" key left out (ids are random and not content).
function canon(v) {
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).filter((k) => k !== 'id').sort().map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
  return JSON.stringify(v ?? null);
}
// cyrb53: small, fast, no crypto needed (this is change detection, not security).
function hash53(str) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) { const c = str.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}
// Content hash of a section. Leaves out what is per-card (id, show) or bookkeeping (mver, from).
export function secHash(sec) {
  const { id, show, mver, from, ...rest } = normalizeSection(sec) || {};
  return hash53(canon(rest));
}

const rid = () => Math.random().toString(36).slice(2, 8);
const uniqueId = (taken, mk) => { let id = mk(); while (taken.has(id)) id = mk(); taken.add(id); return id; };

// Where does a card section stand against the master?
//   synced      same as the master version
//   update      master changed, your copy is untouched  -> safe to apply
//   customized  you edited this card's copy, master unchanged
//   conflict    both changed: your edits are kept until you approve a merge
//   orphan      the master version was deleted
export function sectionStatus(sec, masterById) {
  if (!sec.from) return null;
  const m = masterById.get(sec.from.id);
  if (!m) return 'orphan';
  const cur = secHash(sec), mh = secHash(m);
  if (cur === mh) return 'synced';
  const localEdited = cur !== sec.from.base, masterChanged = mh !== sec.from.base;
  if (localEdited && masterChanged) return 'conflict';
  if (masterChanged) return 'update';
  return 'customized';
}

export const masterIndex = (master) => new Map((master?.sections || []).map((s) => [s.id, s]));

export function reviewItems(cards, master) {
  const byId = masterIndex(master);
  const out = [];
  for (const c of cards) {
    if (c.slug === MASTER_SLUG) continue;
    for (const s of c.sections || []) {
      const status = sectionStatus(s, byId);
      if (!status) continue;
      const m = byId.get(s.from.id);
      out.push({ slug: c.slug, label: c.label || c.slug, section: s.id, title: s.title || 'Untitled', source: s.from.id, version: m ? m.mver || '' : '', status });
    }
  }
  return out;
}

// Picker data: families (same title) with their versions, and how many card sections use each.
export function families(master, cards) {
  const used = new Map();
  for (const c of cards) for (const s of c.sections || []) if (s.from) used.set(s.from.id, (used.get(s.from.id) || 0) + 1);
  const fam = new Map();
  for (const s of master?.sections || []) {
    const key = (s.title || 'Untitled').trim().toLowerCase();
    if (!fam.has(key)) fam.set(key, { title: s.title || 'Untitled', versions: [] });
    fam.get(key).versions.push({ id: s.id, name: s.mver || 'Version', used: used.get(s.id) || 0 });
  }
  return [...fam.values()];
}

export function emptyMaster() {
  return { ...EMPTY_CARD(), slug: MASTER_SLUG, label: 'Master library', name: 'Master library', published: false, listed: false, secretKey: '', expires: '' };
}

// Build the master from existing cards. Same title + same content = one shared version.
// Returns { master, cards } where cards are the (content-unchanged) cards with links added.
export function seedFromCards(cardsIn) {
  const cards = structuredClone(cardsIn.filter((c) => c.slug !== MASTER_SLUG));
  const master = emptyMaster();
  const taken = new Set();
  const byKey = new Map(); // title|hash -> master section
  for (const c of cards) {
    for (let i = 0; i < (c.sections || []).length; i++) {
      const s = normalizeSection(c.sections[i]);
      const title = (s.title || '').trim() || 'Untitled';
      const h = secHash(s);
      const key = title.toLowerCase() + '|' + h;
      let m = byKey.get(key);
      const label = c.label || c.slug;
      if (!m) {
        m = { ...structuredClone(s), id: uniqueId(taken, () => 'm' + rid()), title, show: true, mver: label, from: undefined };
        delete m.from;
        byKey.set(key, m); master.sections.push(m);
      } else if (!m.mver.split(' + ').includes(label)) m.mver = (m.mver + ' + ' + label).slice(0, 60);
      c.sections[i] = { ...s, from: { id: m.id, base: h } };
    }
  }
  // Group by family (title), keep first-seen order, and make version names unique inside a family.
  const order = []; const seen = new Map();
  for (const m of master.sections) { const k = m.title.toLowerCase(); if (!seen.has(k)) { seen.set(k, []); order.push(k); } seen.get(k).push(m); }
  master.sections = [];
  for (const k of order) {
    const names = new Map();
    for (const m of seen.get(k)) {
      const n = (names.get(m.mver) || 0) + 1; names.set(m.mver, n);
      if (n > 1) m.mver = (m.mver + ' ' + n).slice(0, 60);
      master.sections.push(m);
    }
  }
  return { master, cards };
}

// Copy a master version into a card as a new, linked section.
export function addFromMaster(card, m) {
  if ((card.sections || []).length >= MAX_CARD_SECTIONS) throw new Error(`A card can have at most ${MAX_CARD_SECTIONS} sections.`);
  const taken = new Set((card.sections || []).map((s) => s.id));
  const copy = structuredClone(normalizeSection(m));
  copy.id = uniqueId(taken, () => 's' + rid());
  copy.show = true; copy.mver = '';
  copy.from = { id: m.id, base: secHash(m) };
  return { ...card, sections: [...(card.sections || []), copy] };
}

// op: apply (take the master version), keep (accept your copy as it is), unlink.
export function syncSection(card, sectionId, op, master) {
  const i = (card.sections || []).findIndex((s) => s.id === sectionId);
  if (i < 0 || !card.sections[i].from) throw new Error('That section is not linked to the master.');
  const cur = card.sections[i];
  const m = masterIndex(master).get(cur.from.id);
  const sections = [...card.sections];
  if (op === 'unlink') { const { from, ...rest } = cur; sections[i] = rest; return { ...card, sections }; }
  if (!m) throw new Error('The master version no longer exists. You can unlink this section.');
  if (op === 'keep') { sections[i] = { ...cur, from: { id: m.id, base: secHash(m) } }; return { ...card, sections }; }
  if (op === 'apply') {
    const copy = structuredClone(normalizeSection(m));
    sections[i] = { ...copy, id: cur.id, show: cur.show, mver: '', from: { id: m.id, base: secHash(m) } };
    return { ...card, sections };
  }
  throw new Error('Unknown action.');
}
