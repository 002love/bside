import { createElement } from 'react';
import { sidePanel } from '@/components/shell/laterParts';
import { SIDE_PANEL_ID } from '@/components/side/panelId';
import type { SidePanelProps } from '@/components/side/SidePanel';

/** `SidePanel`, and until its file is there an empty one of the same size, so that nothing moves. */
export function LaterSidePanel(props: SidePanelProps) {
  const SidePanel = sidePanel.use(true);
  if (SidePanel) return createElement(SidePanel, props);
  return <div id={SIDE_PANEL_ID} aria-busy="true" className="h-full bg-[var(--bg-rail)]" />;
}
