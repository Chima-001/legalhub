// Fixed project Auth/REST endpoints, server credentials only. Store bytes never pass through this function.
export function materialEndpoint(Client, env) {
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Cache-Control': 'no-store' };
  const json = (status, data) => Response.json(data, { status, headers: cors });
  const fail = (status, error) => json(status, { error });
  const required = (key) => { const v = env(key); if (!v) throw Error('Missing server configuration'); return v; };
  const isKey = (key) => typeof key === 'string' && key.length > 0 && key.split('/').every(s => s !== '' && s !== '.' && s !== '..');
  const storage = async (method, key, ttl, type) => {
    if (!isKey(key)) throw Error('Invalid object key');
    const bucket = required('R2_BUCKET_NAME'), account = required('R2_ACCOUNT_ID');
    if (!/^[a-z0-9-]+$/.test(bucket) || !/^[a-z0-9-]+$/.test(account)) throw Error('Invalid R2 configuration');
    const url = new URL('https://' + bucket + '.' + account + '.r2.cloudflarestorage.com/' + key.split('/').map(encodeURIComponent).join('/'));
    const client = new Client({ accessKeyId: required('R2_ACCESS_KEY_ID'), secretAccessKey: required('R2_SECRET_ACCESS_KEY'), region: 'auto', service: 's3', retries: 0 });
    if (ttl) url.searchParams.set('X-Amz-Expires', String(ttl));
    return client.sign(url, { method, headers: type ? { 'Content-Type': type } : {}, aws: { signQuery: Boolean(ttl) } });
  };
  return async (req) => {
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (req.method !== 'POST') return new Response(null, { status: 405, headers: { ...cors, Allow: 'POST, OPTIONS', 'X-LegalHub-Storage-Contract': 'material-id-key-v1', 'X-LegalHub-Activity-Contract': 'confirmed-removal-v1' } });
    try {
      const token = req.headers.get('Authorization') || '';
      if (!/^Bearer \S+$/i.test(token)) return fail(401, 'Not authenticated');
      const base = new URL(required('SUPABASE_URL')).origin;
      const auth = await fetch(base + '/auth/v1/user', { headers: { apikey: required('SUPABASE_ANON_KEY'), Authorization: token }, redirect: 'error' });
      if (!auth.ok) return fail(401, 'Not authenticated');
      const user = await auth.json();
      if (typeof user?.id !== 'string' || !user.id) return fail(401, 'Not authenticated');
      const { action, key, materialId, fileName, contentType } = await req.json();
      if (action === 'upload') {
        const name = (fileName || 'file.pdf').replace(/[^a-zA-Z0-9._-]/g, '_').slice(-220);
        const path = 'materials/' + user.id + '/' + crypto.randomUUID() + '_' + name;
        return json(200, { uploadUrl: (await storage('PUT', path, 300, contentType || 'application/pdf')).url, key: path });
      }
      if (!['download', 'reject'].includes(action)) return fail(400, 'Unknown action');
      const service = required('SUPABASE_SERVICE_ROLE_KEY');
      const headers = { apikey: service, Authorization: 'Bearer ' + service };
      const single = async (table, select, filters) => {
        const url = new URL('/rest/v1/' + table, base);
        url.searchParams.set('select', select);
        for (const [k, v] of Object.entries(filters)) url.searchParams.set(k, 'eq.' + v);
        const r = await fetch(url, { headers: { ...headers, Accept: 'application/vnd.pgrst.object+json' }, redirect: 'error' });
        return r.ok ? r.json() : null;
      };
      const who = await single('users', 'is_admin', { id: user.id });
      if (action === 'download') {
        if (!isKey(key)) return fail(400, 'Invalid storage key');
        const m = await single('materials', 'status', { storage_path: key });
        if (!m || (m.status !== 'approved' && who?.is_admin !== true)) return fail(403, 'Not authorized to view this file');
        return json(200, { downloadUrl: (await storage('GET', key, 3600)).url });
      }
      if (who?.is_admin !== true) return fail(403, 'Not authorized');
      if (typeof materialId !== 'string' || !materialId || !isKey(key)) return fail(400, 'Missing material ID or storage key');
      const m = await single('materials', 'id,storage_path,uploaded_by,status', { id: materialId, storage_path: key });
      if (!m || m.id !== materialId || m.storage_path !== key) return fail(404, 'Material not found');
      const parts = key.split('/');
      if (!['approved', 'pending'].includes(m.status) || !m.uploaded_by || parts.length !== 3 || parts[0] !== 'materials' || parts[1] !== m.uploaded_by) return fail(409, 'Unverified upload path or material state');
      const checked = async (finish) => {
        const r = await fetch(base + '/rest/v1/rpc/lh_checked_material_removal', { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, redirect: 'error', body: JSON.stringify({ p_actor: user.id, p_material: m.id, p_key: key, p_uploader: m.uploaded_by, p_status: m.status, p_finish: finish }) });
        if (!r.ok || (await r.json()) !== m.id) throw Error('Unconfirmed database result');
      };
      try { await checked(false); } catch { return fail(409, 'Could not verify this removal. No file change requested.'); }
      try {
        const r = await fetch(await storage('DELETE', key, 0), { redirect: 'error' });
        if (r.status !== 204) throw Error('Unconfirmed object removal');
      } catch { return fail(502, 'File removal was not confirmed. No database removal requested. Check before retrying.'); }
      try { await checked(true); } catch { return fail(502, 'Storage acknowledged removal; database completion was not confirmed. Check the file and row before retrying.'); }
      return json(200, { deleted: true });
    } catch { return fail(500, 'Storage operation was not confirmed.'); }
  };
}
