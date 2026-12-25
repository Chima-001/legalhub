// Deterministic single-file JS for Supabase's source deployment; no remote imports, keys, network or deploy.
'use strict';
const fs = require('node:fs'), path = require('node:path');
const root = path.resolve(__dirname, '../supabase/functions/r2-presign');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8').replace(/\r\n/g, '\n').trimEnd();
const lib = read('vendor/aws4fetch-1.0.20.mjs');
const tail = '\nexport { AwsClient, AwsV4Signer };';
if (!lib.endsWith(tail)) throw Error('Unexpected vendored module export');
const app = read('handler.mjs').replace('export function materialEndpoint(', 'function materialEndpoint(');
const entry = '/* aws4fetch 1.0.20 (MIT)\n' + read('vendor/LICENSE.aws4fetch') + '\n*/\n' + lib.slice(0, -tail.length).trimEnd() + '\n' + app + '\nDeno.serve(materialEndpoint(AwsClient, name => Deno.env.get(name)));\n';
if (/^\s*(?:export|import)\s/m.test(entry)) throw Error('Deployment must be self-contained');
module.exports = entry;
if (require.main === module) process.stdout.write(entry);
