/* Opt in after displaying a confirmed action, never for every role=status or every nonempty message. */
(() => {
  'use strict';
  globalThis.LHExpireReceipt = (region, afterwards = '') => {
    const content = region.firstChild, text = region.textContent;
    if (!text || !content || content.nextSibling) return;
    // An invisible ownership token: textContent/innerHTML replacements discard it, even if the new
    // text is identical. The marker adds no accessible text and never calls back into the action.
    const mark = document.createComment('receipt');
    region.append(mark);
    setTimeout(() => {
      if (region.firstChild === content && content.nextSibling === mark && !mark.nextSibling && region.textContent === text)
        region.textContent = afterwards;
      else mark.remove(); // Superseded or detached: never clear somebody else's content.
    }, 7000);
  };
})();
