// Offline interoperability only: the release emits the same SigV4 results as the AWS SDK under
// the S3 query (host-only, unsigned payload) and header (DELETE) profiles used by these clients.
import assert from 'node:assert/strict';
import { S3Client } from 'npm:@aws-sdk/client-s3@3.1175.0';
import { SignatureV4 } from 'npm:@smithy/signature-v4@5.7.6';
import { AwsClient } from '../../../supabase/functions/r2-presign/vendor/aws4fetch-1.0.20.mjs';
const credentials = { accessKeyId: 'fixture-access', secretAccessKey: 'fixture-secret' };
const region = 'auto',
  service = 's3',
  hostname = 'fixture-bucket.fixture-account.r2.cloudflarestorage.com';
const signingDate = new Date('2026-01-02T12:34:56Z'),
  datetime = '20260102T123456Z';
const aws = new S3Client({ region, credentials });
const ref = new SignatureV4({
  service,
  region,
  credentials,
  sha256: aws.config.sha256,
  uriEscapePath: false,
});
const portable = new AwsClient({ ...credentials, service, region });
const hashHeader = 'x-amz-content-sha256';
for (const path of ['/materials/fixture/notes.pdf', '/materials/fixture/week%204%20%2B%20notes.pdf']) {
  for (const [method, expiresIn] of [
    ['PUT', 300],
    ['GET', 3600],
    ['DELETE', 0],
  ]) {
    const url = new URL('https://' + hostname + path);
    if (expiresIn) url.searchParams.set('X-Amz-Expires', String(expiresIn));
    const r = await portable.sign(url, { method, aws: { datetime, signQuery: Boolean(expiresIn) } });
    const request = {
      method,
      protocol: 'https:',
      hostname,
      path,
      query: {},
      headers: { host: hostname, [hashHeader]: 'UNSIGNED-PAYLOAD' },
    };
    if (expiresIn) {
      const { query } = await ref.presign(request, {
        signingDate,
        expiresIn,
        unsignableHeaders: new Set([hashHeader]),
        unhoistableHeaders: new Set([hashHeader]),
      });
      assert.deepEqual(Object.fromEntries(new URL(r.url).searchParams), query);
    } else {
      const { headers } = await ref.sign(request, { signingDate });
      assert.equal(r.headers.get('Authorization'), headers.authorization);
      assert.equal(r.headers.get(hashHeader), headers[hashHeader]);
    }
  }
}
aws.destroy();
console.log(
  'PASS six offline AWS SDK interoperability checks: signed upload, approved read and one-shot removal; ordinary and encoded filenames. No URLs issued for real data.',
);
