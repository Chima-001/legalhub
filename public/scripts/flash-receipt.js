/* Classify the result at its source. Never guess from its words, or time out every live region. */
(() => {
  'use strict';
  function tone(region, kind) {
    if (!region?.textContent || !['success', 'error', 'warning'].includes(kind)) return null;
    // Message writers supply plain text. Never replace an interactive control or a next-step link.
    const child = region.firstElementChild;
    if (
      child &&
      !(region.childNodes.length === 1 && child.matches('span[data-lh-tone]') && !child.childElementCount)
    )
      return null;
    const label = document.createElement('span');
    label.dataset.lhTone = kind;
    label.textContent = region.textContent;
    region.replaceChildren(label);
    return label;
  }
  globalThis.LHTone = tone;
  globalThis.LHExpireReceipt = (region, afterwards = '', kind = 'success') => {
    const label = tone(region, kind);
    if (!label) return;
    const text = label.textContent;
    setTimeout(() => {
      // Even an identical later message owns a different node. Never clear that message.
      if (region.firstChild === label && !label.nextSibling && label.textContent === text)
        region.textContent = afterwards;
    }, 7000);
  };
})();
