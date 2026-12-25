// Only canonical JPEGs prepared by the editor; never store user-controlled filenames, paths or URLs.
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const maximum = 300 * 1024;
async function boundedJSON(req) {
  if (+req.headers.get('content-length') > 414000) throw Error('Too large');
  const stream = req.body?.getReader();
  if (!stream) throw Error('No body');
  const chunks = [];
  let n = 0;
  for (;;) {
    const { done, value } = await stream.read();
    if (done) break;
    n += value.byteLength;
    if (n > 414000) {
      await stream.cancel();
      throw Error('Too large');
    }
    chunks.push(value);
  }
  return JSON.parse(await new Blob(chunks).text());
}
export function flashEndpoint(Client, decode, env, net = fetch) {
  const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Cache-Control': 'no-store',
  };
  const reply = (s, data) => Response.json(data, { status: s, headers: cors });
  return async (req) => {
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (req.method !== 'POST') return reply(405, { error: 'Use POST.' });
    try {
      const base = new URL(env('SUPABASE_URL')).origin,
        token = req.headers.get('authorization');
      if (!/^Bearer \S+$/i.test(token || '')) return reply(401, { error: 'Sign in online.' });
      const member = { apikey: env('SUPABASE_ANON_KEY'), Authorization: token };
      const who = await net(base + '/auth/v1/user', { headers: member, redirect: 'error' });
      const me = who.ok && (await who.json()).id;
      if (!uuid.test(me || '')) return reply(401, { error: 'Sign in online.' });
      let b;
      try {
        b = await boundedJSON(req);
      } catch {
        return reply(400, { error: 'Invalid or oversized request.' });
      }
      const rpc = async (name, p, headers) => {
        const r = await net(base + '/rest/v1/rpc/' + name, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify(p),
          redirect: 'error',
        });
        if (!r.ok)
          throw Object.assign(Error('Unconfirmed'), {
            status: [401, 403].includes(r.status) ? 403 : 409,
          });
        return r.json();
      };
      const object = async (method, asset, body) => {
        if (!uuid.test(asset)) throw Error('Unknown asset');
        const bucket = env('R2_BUCKET_NAME'),
          account = env('R2_ACCOUNT_ID');
        if (![bucket, account].every((x) => typeof x === 'string' && /^[a-z0-9-]+$/.test(x)))
          throw Error('Configuration');
        const url = new URL(
          `https://${bucket}.${account}.r2.cloudflarestorage.com/flashcards/${asset}.jpg`,
        );
        const c = new Client({
          accessKeyId: env('R2_ACCESS_KEY_ID'),
          secretAccessKey: env('R2_SECRET_ACCESS_KEY'),
          region: 'auto',
          service: 's3',
          retries: 0,
        });
        if (method === 'GET') {
          url.searchParams.set('X-Amz-Expires', '180');
          return (await c.sign(url, { method, aws: { signQuery: true } })).url;
        }
        const signed = await c.sign(url, {
          method,
          body,
          headers: body ? { 'Content-Type': 'image/jpeg' } : undefined,
        });
        return net(signed, { redirect: 'error' });
      };
      if (b.action === 'image') {
        if (
          !uuid.test(b.card) ||
          !uuid.test(b.asset) ||
          (await rpc('lh_flash_visible', { p_card: b.card, p_asset: b.asset }, member)) !== true
        )
          return reply(403, { error: 'Card unavailable.' });
        return reply(200, { url: await object('GET', b.asset) });
      }
      const service = env('SUPABASE_SERVICE_ROLE_KEY');
      const change = (action, args = {}) =>
        rpc(
          'lh_flash_change',
          { ...args, p_actor: me, p_action: action },
          { apikey: service, Authorization: 'Bearer ' + service },
        );
      const sweep = async () => {
        const ids = await change('queue');
        let removed = 0;
        for (const id of ids) {
          const r = await object('DELETE', id);
          if (r.status !== 204) break;
          await change('ack', { p_asset: id });
          removed++;
        }
        return { removed, more: removed < ids.length || ids.length === 20 };
      };
      if (b.action === 'cleanup') return reply(200, await sweep());
      if (
        !['add', 'replace', 'caption', 'earlier', 'later', 'delete'].includes(b.action) ||
        !uuid.test(b.course) ||
        !Number.isInteger(b.revision) ||
        b.revision < 0 ||
        (b.action !== 'add' && !uuid.test(b.card))
      )
        return reply(400, { error: 'Invalid card or course.' });
      const args = {
        p_course: b.course,
        p_revision: b.revision,
        p_card: b.action === 'add' ? null : b.card,
      };
      if (['add', 'replace', 'caption'].includes(b.action)) {
        if (typeof b.caption !== 'string' || !b.caption.trim() || b.caption.length > 800)
          return reply(400, { error: 'Provide a text alternative (1–800 characters).' });
        args.p_caption = b.caption.trim();
      }
      if (['add', 'replace'].includes(b.action)) {
        if (typeof b.image !== 'string' || b.image.length > 4 * Math.ceil(maximum / 3))
          return reply(400, { error: 'JPEG exceeds 300 KiB.' });
        // Reserve first: authorize admin before decode/R2 and leave a recoverable orphan record on failure.
        const asset = await change('reserve', { p_course: b.course, p_revision: b.revision });
        let bytes, dim;
        try {
          bytes = Uint8Array.from(atob(b.image), (s) => s.charCodeAt(0));
          if (
            bytes.length > maximum ||
            bytes[0] !== 255 ||
            bytes[1] !== 216 ||
            bytes.at(-2) !== 255 ||
            bytes.at(-1) !== 217
          )
            throw Error();
          dim = decode(bytes, {
            useTArray: true,
            tolerantDecoding: false,
            maxResolutionInMP: 2.56,
            maxMemoryUsageInMB: 96,
          });
          if (![dim.width, dim.height].every((x) => Number.isInteger(x) && x > 0 && x <= 1600))
            throw Error();
        } catch {
          return reply(400, { error: 'Use a complete JPEG no larger than 1600 pixels / 300 KiB.' });
        }
        if (![200, 201].includes((await object('PUT', asset, bytes)).status))
          return reply(502, { error: 'New image storage not confirmed. Existing card unchanged.' });
        Object.assign(args, {
          p_asset: asset,
          p_width: dim.width,
          p_height: dim.height,
          p_bytes: bytes.length,
        });
      }
      const result = await change(b.action, args);
      let cleanupPending = false;
      try {
        cleanupPending = (await sweep()).more;
      } catch {
        cleanupPending = true;
      }
      return reply(200, { ...result, cleanupPending });
    } catch (e) {
      return reply(e.status || 502, {
        error: 'Change or access not confirmed. Reload the deck before retrying.',
      });
    }
  };
}
