// Local-only owner review. In-memory Postgres, real feature code, synthetic Auth and object transport.
// Fixed loopback host/origin and an explicit RPC allowlist. No connector, shell, deployment or live client.
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { samplePDF } from './sample-pdf.mjs';
import { alertFixture, uid } from '../materials/alert-fixture.mjs';
import { sqlFile } from '../materials/release-fixture.mjs';
import { flashEndpoint } from '../../supabase/functions/flashcards/handler.mjs';
const jpeg = createRequire(new URL('../materials/browser/package.json', import.meta.url))('jpeg-js');
const pub = fileURLToPath(new URL('../../public/', import.meta.url));
const modes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript',
  '.mjs': 'application/javascript',
  '.json': 'application/json',
  '.css': 'text/css',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
};
export async function practice(port = 0, host = '127.0.0.1', mount = '/') {
  if (!['/', '/public/'].includes(mount)) throw Error('Unknown practice mount.');
  if (!['127.0.0.1', 'localhost'].includes(host)) throw Error('Loopback hosts only.');
  const f = await alertFixture(),
    { db, query, scalar, as, service } = f;
  const bytes = new Map(),
    pdf = samplePDF(),
    sample = await readFile(new URL('./fixtures/sample-card.jpg', import.meta.url));
  let origin,
    down = false,
    chain = Promise.resolve();
  const counts = { approved: 0, covers: 0 };
  for (const m of [
    '013-personal-upload-email.sql',
    '014-admin-activity.sql',
    '015-course-units.sql',
    '016-course-flashcards.sql',
    '017-course-resources.sql',
  ])
    await db.exec(await sqlFile(m));
  await f.add(11, 'Case reading worksheet', f.key(11), 'approved');
  await f.add(12, 'Practice tutorial', f.key(12), 'approved');
  await f.add(13, 'Unapproved copy');
  await db.exec(
    "insert into public.academic_term values(true,2026,2,'2026-09-01','2026-12-01','2026-12-18',1)",
  );
  await as(2);
  const scope = ['100L', 'second'];
  const directory = await scalar('select public.lh_flash_desks($1,$2)', scope),
    deck = directory.find((d) => d.name === 'Legal Method');
  const who = uid(2);
  await scalar(
    "select public.lh_write_course_v2($1,'edit',$2,1,'100L','second',null,0,'Legal Method','PUL 102','i edit Legal Method',2)",
    [who, deck.course],
  );
  const flashArgs = [
    'p_actor',
    'p_action',
    'p_course',
    'p_revision',
    'p_card',
    'p_asset',
    'p_caption',
    'p_width',
    'p_height',
    'p_bytes',
  ];
  const call = (name, keys, values) =>
    scalar(
      `select public.${name}(${keys.map((k, i) => '$' + (i + 1)).join(',')})`,
      keys.map((k) => k==='p_rows' ? JSON.stringify(values[k]) : values[k] ?? null),
    );
  const change = async (v) => {
    await service();
    return call('lh_flash_change', flashArgs, v);
  };
  // Distinct, finished educational JPEGs and legacy caption metadata. Neither is runtime decoration.
  const plates = await Promise.all(
    [1, 2, 3, 4].map((i) => readFile(new URL(`./fixtures/plate-${i}.jpg`, import.meta.url))),
  );
  const groups = [
    ['Legal Method', [plates[0], sample]],
    ['Customary Law', plates.slice(1, 3)],
    ['Philosophy', [plates[3]]],
  ];
  for (const [name, images] of groups) {
    const course = directory.find((d) => d.name === name).course;
    for (const [i, img] of images.entries()) {
      const base = { p_actor: who, p_course: course, p_revision: i },
        asset = await change({ ...base, p_action: 'reserve' });
      bytes.set(asset, img);
      await change({
        ...base,
        p_action: 'add',
        p_asset: asset,
        p_width: img === sample ? 1000 : 800,
        p_height: img === sample ? 1400 : 600,
        p_bytes: img.length,
        p_caption: 'Legacy caption not displayed ' + (i + 1),
      });
    }
  }
  await as(2);
  const practiceGroup = await scalar(
    "select public.lh_write_curriculum($1,'add',null,0,'Practice','','i add Practice')",
    [who],
  );
  const singleCourse = await scalar(
    "select public.lh_write_course_v2($1,'add',null,0,'200L','first',$2,1,'Practice seminar','','i add Practice seminar',null)",
    [who, practiceGroup],
  );
  const keys = {
    ...f.calls,
    lh_write_course_v2: [...f.calls.lh_write_course, 'p_units'],
    lh_flash_desks: ['p_level', 'p_semester'],
    lh_desk_courses: ['p_level', 'p_semester'],
    lh_course_resource_editor: ['p_actor','p_course'],
    lh_save_course_resources: ['p_actor','p_course','p_listing_revision','p_revision','p_rows'],
    lh_my_upload_email: ['p_actor'],
    lh_admin_activity: ['p_category', 'p_before_at', 'p_before_id', 'p_limit'],
  };
  const wrapped = (data) => ({ data, error: null });
  const getAsset = (s) =>
    s
      .split('/')
      .at(-1)
      .replace(/\.jpg$/, '');
  async function request(kind, body) {
    const n = body.who;
    if (![2, 3, 4].includes(n)) throw Error('Use a fixture account.');
    await as(n);
    if (kind === 'inventory') {
      const answer = await query(
        "select id,status,material_name,file_name,course,level,semester,storage_path from public.materials where status='approved'",
      );
      if (Array.isArray(body.ids)) counts.approved++;
      return wrapped(body.ids ? answer.filter((x) => body.ids.includes(x.id)) : answer);
    }
    if (kind === 'rpc') {
      const { name, args } = body;
      if (name === 'get_effective_level') return wrapped('100L');
      if (name === 'get_my_level_context')
        return wrapped({ level: '100L', account_id: uid(n), assignment_year: 2026 });
      if (!Object.hasOwn(keys, name)) throw Error('Outside practice scope');
      return wrapped(await call(name, keys[name], args));
    }
    if (kind !== 'function') throw Error('No operation.');
    const b = body.body;
    if (body.name === 'r2-presign' && b.action === 'download') {
      counts.covers++;
      return wrapped({ downloadUrl: origin + '/fixture/book.pdf' });
    }
    if (body.name !== 'flashcards') throw Error('No such practice function');
    class Client {
      async sign(url, options) {
        if (options.method === 'GET') return { url: origin + '/fixture/image/' + getAsset(url.pathname) };
        return new Request(url, options);
      }
    }
    const handler = flashEndpoint(
      Client,
      jpeg.decode,
      (k) =>
        ({
          SUPABASE_URL: 'https://project.invalid',
          R2_ACCOUNT_ID: 'fixture',
          R2_BUCKET_NAME: 'fixture',
          SUPABASE_SERVICE_ROLE_KEY: 'fixture-service',
          SUPABASE_ANON_KEY: 'fixture-anon',
        })[k],
      async (u, o) => {
        if (u instanceof Request) {
          const a = getAsset(new URL(u.url).pathname);
          if (u.method === 'PUT') {
            bytes.set(a, Buffer.from(await u.arrayBuffer()));
            return new Response(null, { status: 200 });
          }
          if (u.method === 'DELETE') {
            bytes.delete(a);
            return new Response(null, { status: 204 });
          }
          throw Error();
        }
        if (u.endsWith('/auth/v1/user')) return Response.json({ id: uid(n) });
        const v = JSON.parse(o.body);
        try {
          if (u.endsWith('/lh_flash_visible')) {
            await as(n);
            return Response.json(await call('lh_flash_visible', ['p_card', 'p_asset'], v));
          }
          if (u.endsWith('/lh_flash_change')) return Response.json(await change(v));
          throw Error();
        } catch (e) {
          return Response.json({}, { status: e.code === '42501' ? 403 : 409 });
        }
      },
    );
    const reply = await handler(
      new Request('https://edge.invalid', {
        method: 'POST',
        headers: { Authorization: 'Bearer fixture' },
        body: JSON.stringify(b),
      }),
    );
    if (!reply.ok) throw Error('Card change refused');
    return wrapped(await reply.json());
  }
  const shared = (src) =>
    src
      .replace(/<script\b[^>]*src="https?:[^>]*>[\s\S]*?<\/script>/gi, (m) =>
        m.includes('@supabase')
          ? '<script src="/fixture/client.js"></script>'
          : m.includes('pdf.min.js')
            ? '<script src="/fixture/covers.js"></script>'
            : '',
      )
      .replace(/<link\b[^>]*href="https?:[^>]*>/gi, '');
  const review = `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Local reading lab</title><link rel="stylesheet" href="/pwa/reader.css"><script src="/scripts/auth/session-policy.js"></script><script src="/fixture/client.js"></script><script src="/pwa/shelf.js"></script><script src="/scripts/auth/supabase-client.js"></script></head><body class="reading-room"><main><p class="reader-kicker">LOCAL PRACTICE / M09–M11</p><h1>Reading lab</h1><p>No real account, file or project is connected. Pick a practice identity, then use the actual pages below. Reading is isolated by account.</p><button onclick="practiceChoose(2);location.href='/pages/admin-settings.html'">Enter as admin</button> <button onclick="practiceChoose(3);location.href='/pages/semester.html?level=100L&semester=second'">Enter as student</button><h2>Review routes</h2><p><a href="/pages/semester.html?level=100L&semester=second">100L · Second semester</a> · <a href="/pages/pdf.html?level=all">Course Library</a> · <a href="/pages/profile.html">Profile settings</a> · <a href="/index.html">Home / install</a> · <a href="/pages/admin-settings.html">Admin Settings</a></p><p><a href="/fixture/sample.jpg" download="practice-card.jpg">Download a finished sample image</a> to practise weekly replacement. The seeded deck and PDF are fixtures, not student content.</p></main></body></html>`;
  const server = http.createServer(async (req, res) => {
    if (down) {
      res.destroy();
      return;
    }
    if (req.headers.host !== new URL(origin).host) {
      res.writeHead(400);
      res.end();
      return;
    }
    const u = new URL(req.url, origin),
      rel = u.pathname.startsWith('/fixture/')
        ? u.pathname.slice(1)
        : u.pathname.startsWith(mount)
          ? decodeURIComponent(u.pathname.slice(mount.length))
          : null;
    if (rel === null) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src blob:; frame-src 'self' blob:; base-uri 'self'; form-action 'self'",
    );
    const send = (type, v, status = 200) => {
      res.writeHead(status, { 'Content-Type': type });
      res.end(v);
    };
    try {
      if (req.method === 'POST') {
        if (
          req.headers.origin !== origin ||
          !['fixture/rpc', 'fixture/inventory', 'fixture/function'].includes(rel)
        )
          return send('text/plain', 'Refused', 403);
        let parts = [],
          length = 0;
        for await (const p of req) {
          length += p.length;
          if (length > 450000) return send('text/plain', 'Too big', 413);
          parts.push(p);
        }
        const body = JSON.parse(Buffer.concat(parts));
        const job = chain.then(() => request(rel.slice(8), body));
        chain = job.catch(() => {});
        try {
          return send('application/json', JSON.stringify(await job));
        } catch (e) {
          return send(
            'application/json',
            JSON.stringify({
              error: { code: e.code || 'fixture', message: 'Local practice operation refused' },
            }),
          );
        }
      }
      if (req.method !== 'GET') return send('text/plain', 'GET only', 405);
      if (rel === 'review')
        return send(
          modes['.html'],
          review.replace(/(["'])\/(?=(?:pwa|pages|scripts)\/|index\.html)/g, '$1' + mount),
        );
      if (rel === 'fixture/client.js')
        return send(modes['.js'], await readFile(new URL('./practice-client.js', import.meta.url)));
      if (rel === 'fixture/covers.js')
        return send(
          modes['.js'],
          "window.pdfjsLib={GlobalWorkerOptions:{},getDocument:()=>({promise:Promise.reject(Error('Fixture cover'))})};",
        );
      if (rel === 'fixture/sample.jpg') return send('image/jpeg', sample);
      if (rel === 'fixture/book.pdf') return send('application/pdf', pdf);
      if (rel.startsWith('fixture/image/')) {
        const b = bytes.get(rel.split('/').at(-1));
        return send('image/jpeg', b || '', b ? 200 : 404);
      }
      if (rel === 'scripts/auth/supabase-client.js')
        return send(
          modes['.js'],
          (await readFile(path.join(pub, 'scripts/auth/supabase-client.js'), 'utf8'))
            .replace(/const SUPABASE_URL = "[^"]+";/, 'const SUPABASE_URL = location.origin;')
            .replace(/const SUPABASE_ANON_KEY = "[^"]+";/, 'const SUPABASE_ANON_KEY = "public-fixture";'),
        );
      const key = !rel || rel.endsWith('/') ? rel + 'index.html' : rel,
        file = path.resolve(pub, key);
      if (!file.startsWith(pub) || !Object.hasOwn(modes, path.extname(file)))
        return send('text/plain', 'Not found', 404);
      const b = await readFile(file);
      return send(modes[path.extname(file)], key.endsWith('.html') ? shared(b.toString()) : b);
    } catch {
      return send('text/plain', 'Not found', 404);
    }
  });
  await new Promise((ok, no) => {
    server.once('error', no);
    server.listen(port, '127.0.0.1', ok);
  });
  origin = 'http://' + host + ':' + server.address().port;
  return {
    origin,
    counts,
    bytes,
    course: deck.course,
    singleCourse,
    // Optional synthetic examples for the course-resource browser journey, never production seed data.
    resourceExamples: async () => {
      await as(2);
      const group=await scalar("select public.lh_write_curriculum($1,'add',null,0,'Parallel','','i add Parallel')",[who]);
      const other=await scalar("select public.lh_write_course_v2($1,'add',null,0,'200L','first',$2,1,'Practice seminar','','i add Practice seminar',null)",[who,group]);
      await as(0);
      for(const [i,title,status] of [[14,'Seminar workbook','approved'],[15,'Unapproved seminar draft','pending']]){
        await f.add(i,title,f.key(i),status);
        await query("update public.materials set level='200L',semester='first',course='Practice seminar' where id=$1",[uid(100+i)]);
      }
      return {other,group:practiceGroup,pdf:uid(114)};
    },
    down(v) {
      down = v;
    },
    revisePlate: () =>
      (chain = chain.then(async () => {
        await as(2);
        const d = (await scalar('select public.lh_flash_desks($1,$2)', scope)).find(
            (d) => d.course === deck.course,
          ),
          c = d.cards[0],
          base = { p_actor: who, p_course: d.course, p_revision: d.revision };
        const asset = await change({ ...base, p_action: 'reserve' });
        bytes.set(asset, plates[2]);
        await change({
          ...base,
          p_action: 'replace',
          p_card: c.id,
          p_asset: asset,
          p_width: 800,
          p_height: 600,
          p_bytes: plates[2].length,
          p_caption: 'Replacement fixture.',
        });
        return asset;
      })),
    renamePrepared: () =>
      (chain = chain.then(async () => {
        await as(0);
        await query("update public.materials set material_name='Revised practice worksheet' where id=$1", [
          uid(111),
        ]);
      })),
    withdraw: () =>
      (chain = chain.then(async () => {
        await as(0);
        await query("update public.materials set status='rejected' where id=$1", [uid(111)]);
      })),
    close: async () => {
      server.closeAllConnections();
      await new Promise((ok) => server.close(ok));
      await db.close();
    },
  };
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const x = await practice(4317);
  console.log('LOCAL PRACTICE ONLY · open ' + x.origin + '/review · Ctrl+C to stop.');
}
