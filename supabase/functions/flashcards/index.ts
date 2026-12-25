import jpeg from 'npm:jpeg-js@0.4.4';
import { AwsClient } from '../r2-presign/vendor/aws4fetch-1.0.20.mjs';
import { flashEndpoint } from './handler.mjs';
Deno.serve(flashEndpoint(AwsClient, jpeg.decode, (name: string) => Deno.env.get(name)));
