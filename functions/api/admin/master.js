import { listCards, getCard, putCard } from '../../../lib/store.js';
import { MASTER_SLUG, families, reviewItems, seedFromCards, addFromMaster, syncSection } from '../../../lib/master.js';

const fail = (error, status = 400) => Response.json({ error }, { status });

async function summary(env) {
  const cards = await listCards(env);
  const master = cards.find((c) => c.slug === MASTER_SLUG) || null;
  const others = cards.filter((c) => c.slug !== MASTER_SLUG);
  return { exists: !!master, families: master ? families(master, others) : [], items: master ? reviewItems(others, master) : [] };
}

export async function onRequestGet({ env }) { return Response.json(await summary(env)); }

// Actions: create (build the master from your cards), add (copy a master version into a card),
// sync (apply / keep / unlink one linked section). Nothing here runs unless you ask for it in the editor.
export async function onRequestPost({ request, env }) {
  const b = await request.json().catch(() => ({}));
  if (b.action === 'create') {
    if (await getCard(env, MASTER_SLUG)) return fail('The master library already exists.', 409);
    const { master, cards } = seedFromCards(await listCards(env));
    if (master.sections.length > 60) return fail('Too many different sections to build the master (limit 60).');
    for (const c of cards) await putCard(env, c.slug, c);
    await putCard(env, MASTER_SLUG, master);
    return Response.json(await summary(env), { status: 201 });
  }
  const master = await getCard(env, MASTER_SLUG);
  if (!master) return fail('Create the master library first.', 404);
  const card = await getCard(env, String(b.slug || ''));
  if (!card || card.slug === MASTER_SLUG) return fail('Card not found.', 404);
  try {
    let next;
    if (b.action === 'add') {
      const m = master.sections.find((s) => s.id === b.source);
      if (!m) return fail('That master version was not found.', 404);
      next = addFromMaster(card, m);
    } else if (b.action === 'sync') {
      next = syncSection(card, String(b.section || ''), String(b.op || ''), master);
    } else return fail('Unknown action.');
    await putCard(env, card.slug, next);
  } catch (e) { return fail(e.message); }
  return Response.json({ ...(await summary(env)), card: await getCard(env, card.slug) });
}
