// utils/layout.ts — which page layout is on (Settings → Display).

/** The overview layout: one chart driven by the totals, and trackers as rows. */
export const overviewLayout = (): boolean => document.documentElement.dataset['layout'] === 'overview';

/** Switches the layout. The pages hear layoutchange and draw themselves again. */
export function applyLayout(layout: string | undefined): void {
  const html = document.documentElement;
  if ((html.dataset['layout'] ?? '') === (layout ?? '')) return;
  if (layout) html.dataset['layout'] = layout;
  else delete html.dataset['layout'];
  document.dispatchEvent(new CustomEvent('layoutchange'));
}
