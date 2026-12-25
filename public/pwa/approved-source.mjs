// Use the already-deployed Library API. Never infer approval from a book card, cached metadata,
// a thumbnail URL or the moderator's permission to preview pending uploads.
import { completePDF } from './reading-data.mjs';
const idOK = (s) => typeof s === 'string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(s);
async function version(s) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))), (x) =>
    x.toString(16).padStart(2, '0'),
  ).join('');
}
export async function approvedRows(client, viewer, ids) {
  if (!idOK(viewer) || !Array.isArray(ids) || ids.length > 100 || ids.some((id) => !idOK(id)))
    throw Error('Invalid reading selection.');
  const who = await client.auth.getUser();
  if (who.error || who.data?.user?.id !== viewer) throw Error('Sign in to check this file.');
  if (!ids.length) return [];
  const { data, error } = await client
    .from('materials')
    .select('id,status,material_name,file_name,course,level,semester,storage_path')
    .eq('status', 'approved')
    .in('id', ids);
  if (
    error ||
    !Array.isArray(data) ||
    data.some(
      (m) =>
        m.status !== 'approved' ||
        !ids.includes(m.id) ||
        typeof m.storage_path !== 'string' ||
        !m.storage_path.trim(),
    ) ||
    new Set(data.map((m) => m.id)).size !== data.length
  )
    throw Error('Could not confirm the approved file list.');
  const rows = await Promise.all(
    data.map(async (m) => ({
      id: m.id,
      title: m.material_name || m.file_name,
      level: m.level,
      semester: m.semester,
      course: m.course,
      key: m.storage_path,
      version: await version(m.storage_path),
    })),
  );
  const end = await client.auth.getSession();
  if (end.error || end.data?.session?.user?.id !== viewer) throw Error('The reading account changed.');
  return rows;
}
export async function approvedBytes(client, viewer, id, initial) {
  const m = initial || (await approvedRows(client, viewer, [id]))[0];
  if (m?.id !== id) throw Error('This PDF is no longer approved.');
  const { data, error } = await client.functions.invoke('r2-presign', {
    body: { action: 'download', key: m.key },
  });
  if (error || !data?.downloadUrl) throw Error('Could not open the approved PDF.');
  const blob = await completePDF(
    await fetch(data.downloadUrl, {
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    }),
  );
  const item = (await approvedRows(client, viewer, [id]))[0];
  if (item?.key !== m.key || item?.version !== m.version)
    throw Error('This PDF changed or was withdrawn while loading.');
  return { item, blob };
}
