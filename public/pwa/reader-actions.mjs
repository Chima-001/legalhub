import { approvedBytes } from './approved-source.mjs';
import { pdfData } from './reading-data.mjs';
export function displayPDF(blob, title, download = false) {
  const url = URL.createObjectURL(blob),
    link = document.createElement('a');
  link.textContent = 'Open full PDF in device viewer';
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  if (download) {
    link.download = title.replace(/\.pdf$/i, '') + '.pdf';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    return;
  }
  const d = document.createElement('dialog');
  d.className = 'offline-pdf';
  const h = document.createElement('h2');
  h.textContent = title;
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = 'Close PDF';
  close.onclick = () => d.close();
  const obj = document.createElement('object');
  obj.data = url;
  obj.type = 'application/pdf';
  obj.setAttribute('aria-label', title);
  d.append(h, close, link, obj);
  document.body.append(d);
  const release = () => {
    if (d.open) d.close();
  };
  for (const event of ['pagehide', 'lh:shelf-change', 'lh:live-exit']) addEventListener(event, release);
  d.onclose = () => {
    for (const event of ['pagehide', 'lh:shelf-change', 'lh:live-exit']) removeEventListener(event, release);
    obj.remove();
    link.removeAttribute('href');
    URL.revokeObjectURL(url);
    d.remove();
  };
  d.showModal();
}
export async function readApproved(client, book, viewer, download, note) {
  const bridge = window.LHReading,
    S = window.LHShelf,
    start = bridge?.ticket(),
    initial = S?.fence();
  let exited = false;
  const leave = () => {
    exited = true;
  };
  for (const e of ['pagehide', 'lh:live-exit', 'lh:shelf-change']) addEventListener(e, leave);
  try {
    if (window.LHSession?.offlinePage() || !navigator.onLine) {
      const t = S?.fence();
      if (!t || t.split('/')[0] !== viewer) throw Error('Sign in to open your saved files.');
      const k = 'pdf:' + book.materialId,
        meta = (await S.list(t)).find((x) => x.key === k),
        blob = meta && (await S.file(t, k));
      if (!blob || blob.size !== meta.binary)
        throw Error('Not saved on this device. Reconnect to open this PDF.');
      if (!exited) {
        displayPDF(blob, meta.title, download);
        note('Opened from this device.','success');
      }
      return;
    }
    note('Opening approved PDF…');
    const { item, blob } = await approvedBytes(client, viewer, book.materialId);
    const who = await client.auth.getUser();
    if (exited || who.error || who.data?.user?.id !== viewer || (initial && S.fence() !== initial)) return;
    let tone='warning', status='Opened online · offline storage unavailable.';
    const t = await start;
    if (t && t.split('/')[0] === viewer)
      try {
        await S.put(t, 'pdf:' + book.materialId, pdfData(item), blob);
        const ready=await S.launcher();tone=ready?'success':'warning';status = ready
          ? `Available offline · ${(blob.size / 1024).toFixed(1)} KiB saved on this device.`
          : 'File saved on this device. Offline launch is not ready; visit Home online before disconnecting.';
        navigator.storage?.persist?.().catch(() => {});
      } catch (e) {
        status =
          e.name === 'QuotaExceededError'
            ? 'Opened online · device storage is full. Remove something and reopen to save.'
            : 'Opened online · not saved: ' + e.message;
      }
    if (exited || (window.LHSession && !window.LHSession.allowed(viewer))) return;
    note(status,tone);
    displayPDF(blob, item.title, download);
  } catch (e) {
    if (!exited) note(e.message || 'Could not open this PDF. Try again online.','error');
  } finally {
    for (const e of ['pagehide', 'lh:live-exit', 'lh:shelf-change']) removeEventListener(e, leave);
  }
}
