// CLI entry. For a single-source deployment, tools/build-r2-entry.cjs emits these same modules together.
import { AwsClient } from './vendor/aws4fetch-1.0.20.mjs';
import { materialEndpoint } from './handler.mjs';
Deno.serve(materialEndpoint(AwsClient, (name: string) => Deno.env.get(name)));
