import { test } from 'node:test';
import assert from 'node:assert/strict';
import { completePDF, pdfData, calendar, inventory } from '../../public/pwa/reading-data.mjs';
import { approvedRows, approvedBytes } from '../../public/pwa/approved-source.mjs';
import { refresh } from '../../public/pwa/reading-sync.mjs';
import { createHash } from 'node:crypto';
test('Only complete PDF responses; reject ranges, truncated bodies, errors and declared size mismatches', async () => {
  const pdf = '%PDF-1.4\n1 0 obj\n%%EOF\n';
  const b = await completePDF(new Response(pdf));
  assert.equal(await b.text(), pdf);
  for (const r of [
    new Response(pdf, { status: 206 }),
    new Response(pdf, { status: 403 }),
    new Response(pdf, { headers: { 'Content-Range': 'bytes 0-5/15' } }),
    new Response(pdf, { headers: { 'Content-Length': 100 } }),
    new Response('%PDF-1.4'),
    new Response('<html>'),
  ])
    await assert.rejects(completePDF(r));
});
test('Reading projections never save account privileges, signed paths or admin context', () => {
  const m = {
    id: 'one',
    title: 'Study',
    material_name: 'Study',
    can_manage: true,
    downloadUrl: 'private-link',
    key: 'object-key',
    version: 'ref',
  };
  for (const v of [pdfData(m), calendar({ ...m, year: 2027 }), inventory([m])])
    assert(!/can_manage|downloadUrl|private-link|object-key/.test(JSON.stringify(v)));
});
const id = (n) => 'a0000000-0000-4000-8000-' + String(n).padStart(12, '0'),
  me = id(1),
  pdf = '%PDF-1.4\nTest\n%%EOF',
  version = (k) => createHash('sha256').update(k).digest('hex');
function source() {
  const f = {
    viewer: me,
    visible: true,
    err: false,
    signed: [],
    key: 'materials/fixture/first.pdf',
    title: 'New title',
    after: null,
  };
  f.client = {
    auth: {
      getUser: async () => ({ data: { user: { id: f.viewer } } }),
      getSession: async () => ({ data: { session: { user: { id: f.viewer } } } }),
    },
    from(name) {
      assert.equal(name, 'materials');
      return {
        select() {
          return this;
        },
        eq(k, v) {
          assert.equal(k, 'status');
          assert.equal(v, 'approved');
          return this;
        },
        async in(k, ids) {
          assert.equal(k, 'id');
          return f.err
            ? { error: {} }
            : {
                data:
                  f.visible && ids.includes(id(2))
                    ? [{ id: id(2), material_name: f.title, storage_path: f.key, status: 'approved' }]
                    : [],
              };
        },
      };
    },
    functions: {
      async invoke(name, { body }) {
        assert.equal(name, 'r2-presign');
        f.signed.push(body);
        return { data: { downloadUrl: 'https://fixture.invalid/file' } };
      },
    },
  };
  return f;
}
test('Only confirmed approved membership for the same viewer can obtain/copy bytes; recheck after the download', async () => {
  const f = source(),
    orig = globalThis.fetch;
  globalThis.fetch = async () => {
    f.after?.();
    return new Response(pdf);
  };
  try {
    f.visible = false;
    await assert.rejects(approvedBytes(f.client, me, id(2)));
    assert.equal(f.signed.length, 0);
    f.visible = true;
    const a = await approvedBytes(f.client, me, id(2));
    assert.equal(await a.blob.text(), pdf);
    assert.deepEqual(f.signed[0], { action: 'download', key: f.key });
    f.after = () => {
      f.key = 'materials/fixture/replaced.pdf';
    };
    await assert.rejects(approvedBytes(f.client, me, id(2)));
    f.after = () => {
      f.visible = false;
    };
    await assert.rejects(approvedBytes(f.client, me, id(2)));
    f.viewer = id(3);
    await assert.rejects(approvedRows(f.client, me, [id(2)]));
  } finally {
    globalThis.fetch = orig;
  }
});
test('A verified refresh updates titles, fetches approved replacement bytes, removes withdrawals and preserves copies on incomplete checks', async () => {
  const f = source(),
    t = me + '/fixture',
    k = 'pdf:' + id(2),
    w = 'pdf:' + id(4),
    rows = new Map([
      [
        k,
        {
          kind: 'pdf',
          id: id(2),
          title: 'Before',
          key: k,
          stamp: 'one',
          binary: 10,
          version: version(f.key),
        },
      ],
      [w, { kind: 'pdf', id: id(4), title: 'Withdrawn', key: w, stamp: 'two', binary: 10 }],
    ]);
  let n = 2;
  const S = {
    check() {},
    list: async () => [...rows.values()],
    async put(_, k, d, b, s) {
      const old = rows.get(k);
      if (s && old?.stamp !== s) return false;
      rows.set(k, {
        ...d,
        key: k,
        stamp: String(++n),
        binary: b === undefined ? old.binary : b?.size || 0,
        blob: b === undefined ? old.blob : b,
      });
      return true;
    },
    remove: async (_, k) => rows.delete(k),
  };
  const orig = globalThis.fetch;
  globalThis.fetch = async () => new Response(pdf);
  try {
    await refresh(f.client, S, t);
    assert.equal(rows.get(k).title, f.title);
    assert(!rows.has(w));
    assert.equal(f.signed.length, 0);
    f.key = 'materials/fixture/second.pdf';
    await refresh(f.client, S, t);
    assert.equal(rows.get(k).version, version(f.key));
    assert.equal(await rows.get(k).blob.text(), pdf);
    f.err = true;
    const before = rows.get(k);
    assert.match(await refresh(f.client, S, t), /could not be checked/);
    assert.equal(rows.get(k), before);
  } finally {
    globalThis.fetch = orig;
  }
});

test('A partial resource response cannot replace a saved desk; a confirmed empty shortcut list can', async () => {
  const old={key:'desk:200L/first',level:'200L',semester:'first',kind:'desk',stamp:7}, scope={level:old.level,semester:old.semester};
  const live={id:id(8),slug:'course-eight',name:'Course Eight',key:'Eight',code:'',archived:false,revision:1,curriculum_id:null,curriculum_name:null,...scope};
  const original=globalThis.fetch;
  const index=JSON.parse(await (await import('node:fs/promises')).readFile(new URL('../../public/data/semester-desks/index.json',import.meta.url)));
  let put=null;
  const client={rpc:async(name,args)=>{assert.equal(name,'lh_desk_courses');assert.deepEqual(args,{p_level:scope.level,p_semester:scope.semester});return {data:[live]};}};
  const shelf={root:'https://reading.example.invalid/public/',check(){},list:async()=>[old],put:async(_,k,v,b,stamp)=>{assert.equal(k,old.key);assert.equal(stamp,7);put=v;return true;}};
  try{
    globalThis.fetch=async()=>Response.json(index);
    assert.match(await refresh(client,shelf,'fixture'),/could not be checked/);assert.equal(put,null);
    live.resource_rows=[];assert.match(await refresh(client,shelf,'fixture'),/up to date/);assert.deepEqual(put.view.courses[0].resources,[]);
  }finally{globalThis.fetch=original;}
});
