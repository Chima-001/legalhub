// Both deployment paths register a handler in the same offline harness. No remote module resolution.
export async function loadEntry() {
  if (Deno.env.get('LEGALHUB_R2_ENTRY') === 'cli')
    await import('../../../supabase/functions/r2-presign/index.ts');
  else {
    const { default: entry } = await import('../../../tools/build-r2-entry.cjs');
    await import('data:text/javascript;base64,' + btoa(entry));
  }
}
