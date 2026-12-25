import { approvedRows, approvedBytes } from './approved-source.mjs';
import { pdfData, inventory, calendar, scopeKey, deskData, cardData, deckIndex } from './reading-data.mjs';
import { managedDesk, readDeskCourses } from '../scripts/academic/catalog.mjs';
import { readDecks, fetchCard } from '../scripts/academic/flash-deck.mjs';
// Reconcile only previously prepared items. A failed/partial server read is not an empty catalogue.
export async function refresh(client, S, t) {
  S.check(t);
  const rows = await S.list(t);
  let failed = 0,
    removed = 0;
  const run = async (f) => {
    try {
      S.check(t);
      await f();
    } catch {
      failed++;
    }
  };
  const pdfs = rows.filter((x) => x.kind === 'pdf');
  for (let at = 0; at < pdfs.length; at += 100)
    await run(async () => {
      const batch = pdfs.slice(at, at + 100);
      const viewer = t.split('/')[0],
        files = await approvedRows(
          client,
          viewer,
          batch.map((x) => x.id),
        );
      const live = new Map(files.map((x) => [x.id, x]));
      for (const old of batch)
        await run(async () => {
          const m = live.get(old.id);
          if (!m) {
            if (await S.remove(t, old.key, old.stamp)) removed++;
            return;
          }
          if (m.version !== old.version || !old.binary) {
            // Never label retired bytes as the new version. Keep the stable ID to retry on reconnect.
            if (!(await S.put(t, old.key, pdfData(m), null, old.stamp))) return;
            const pending = (await S.list(t)).find((x) => x.key === old.key);
            if (!pending || pending.binary || pending.version !== m.version) return;
            const { item, blob } = await approvedBytes(client, viewer, m.id, m);
            await S.put(t, old.key, pdfData(item), blob, pending.stamp);
          } else await S.put(t, old.key, pdfData(m), undefined, old.stamp);
        });
    });
  const desk = managedDesk(
    async (f) => {
      const r = await fetch(new URL('data/semester-desks/' + f, S.root), {
        cache: 'no-store',
        credentials: 'omit',
      });
      if (!r.ok) throw Error();
      return r.json();
    },
    (l, s) => readDeskCourses(client, l, s),
  );
  for (const old of rows.filter((x) => x.kind === 'desk'))
    await run(async () => {
      const d = await desk(old);
      await S.put(t, old.key, deskData(old, d), undefined, old.stamp);
    });
  const scopes = new Map(rows.filter((x) => ['deck', 'image'].includes(x.kind)).map((x) => [scopeKey(x), x]));
  for (const [scope, r] of scopes)
    await run(async () => {
      const ds = await readDecks(client, r),
        cards = new Map(ds.flatMap((d) => d.cards.map((c, i) => [c.id, { d, c, i }])));
      const index = rows.find((x) => x.key === 'deck:' + scope);
      if (index) await S.put(t, index.key, deckIndex(r, ds), undefined, index.stamp);
      for (const old of rows.filter((x) => x.kind === 'image' && scopeKey(x) === scope)) {
        const live = cards.get(old.id);
        if (!live) {
          if (await S.remove(t, old.key, old.stamp)) removed++;
          continue;
        }
        const { d, c, i } = live,
          meta = cardData(r, d, c, i);
        if (old.version === c.asset && old.binary) await S.put(t, old.key, meta, undefined, old.stamp);
        else {
          // Invalidate old bytes even if the replacement cannot be fetched. Never serve the retired card as current.
          if (!(await S.put(t, old.key, meta, null, old.stamp))) continue;
          const pending = (await S.list(t)).find((x) => x.key === old.key);
          if (!pending || pending.binary || pending.version !== c.asset) continue;
          const blob = await fetchCard(client, c, { check: () => S.check(t) });
          await S.put(t, old.key, meta, blob, pending.stamp);
        }
      }
    });
  for (const old of rows.filter((x) => ['library', 'calendar'].includes(x.kind)))
    await run(async () => {
      if (old.kind === 'calendar') {
        const { data, error } = await client.rpc('get_academic_calendar');
        if (error || !data || !('term' in data)) throw Error();
        await S.put(t, old.key, calendar(data.term), undefined, old.stamp);
      } else {
        const { data, error } = await client
          .from('materials')
          .select('id,file_name,material_name,course,level,semester')
          .eq('status', 'approved');
        if (error || !Array.isArray(data)) throw Error();
        await S.put(t, old.key, inventory(data), undefined, old.stamp);
      }
    });
  S.check(t);
  return (
    (failed ? 'Some updates could not be checked.' : 'Saved reading is up to date.') +
    (removed ? ` ${removed} withdrawn or replaced saved item(s) removed.` : '')
  );
}
