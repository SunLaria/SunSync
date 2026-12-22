/**
 * Smooth scroll to the very end of a box, and make sure it really ends there: while the page
 * glides, messages that were never shown yet can change height, so the end moves. When the glide
 * stops short of the end, jump the remaining distance.
 */
export function scrollToBottomExact(el: HTMLElement) {
  el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  let last = -1;
  let ticks = 0;
  const check = () => {
    ticks += 1;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    const settled = Math.abs(el.scrollTop - last) < 1;
    last = el.scrollTop;
    if (settled && dist > 2) {
      el.scrollTo({ top: el.scrollHeight, behavior: 'auto' });
      if (ticks < 40) window.setTimeout(check, 120);
      return;
    }
    if (!settled && ticks < 60) window.setTimeout(check, 120);
  };
  window.setTimeout(check, 200);
}
