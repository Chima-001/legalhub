// Test boot and contract of the release source. No production settings or network.
// The separate r2-smoke uses a fake database and intercepted object IO to exercise signing/removal behavior.
import assert from 'node:assert/strict';
import { loadEntry } from './load-entry.mjs';
const serve = Deno.serve;
let handler;
try {
  Deno.serve = (fn) => {
    handler = fn;
  };
  for (const [key, value] of Object.entries({
    R2_ACCOUNT_ID: 'fixture',
    R2_BUCKET_NAME: 'fixture',
    R2_ACCESS_KEY_ID: 'test',
    R2_SECRET_ACCESS_KEY: 'test',
    SUPABASE_URL: 'https://fixture.invalid',
    SUPABASE_ANON_KEY: 'fixture',
    SUPABASE_SERVICE_ROLE_KEY: 'fixture',
  }))
    Deno.env.set(key, value);
  await loadEntry();
  const r = await handler(new Request('https://fixture.invalid/functions/v1/r2-presign'));
  assert.equal(r.status, 405);
  assert.equal(r.headers.get('X-LegalHub-Storage-Contract'), 'material-id-key-v1');
  assert.equal(r.headers.get('X-LegalHub-Activity-Contract'), 'confirmed-removal-v1');
  console.log(
    'PASS actual R2 entry boots offline and GET returns the ID/key and confirmed-removal contracts; no signature, RPC, network or object operation.',
  );
} finally {
  Deno.serve = serve;
}
