// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SIDE_PANEL_ID } from '@/components/side/panelId';
import { LaterSidePanel } from '@/components/side/LaterSidePanel';
import type { SidePanelProps } from '@/components/side/SidePanel';
import { LiveCount } from './LiveCount';
import { rollingNumber } from './laterParts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/components/side/SidePanel', () => ({
  SidePanel: ({ tab }: SidePanelProps) => <p>the {tab}</p>,
}));
vi.mock('@/components/RollingNumber', () => ({
  RollingNumber: ({ value }: { value: number }) => <i>{value}</i>,
}));

let root: Root;
let box: HTMLDivElement;
beforeEach(() => {
  box = document.createElement('div');
  document.body.append(box);
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
});

it('keeps the place of the side panel until its file is there', async () => {
  const props = { tab: 'queue' } as SidePanelProps;
  act(() => root.render(<LaterSidePanel {...props} />));
  const place = document.getElementById(SIDE_PANEL_ID)!;
  expect(place.className).toContain('h-full');
  expect(place.textContent).toBe('');
  await vi.waitFor(() => act(async () => expect(box.textContent).toBe('the queue')));
});

it('shows how many play as a plain number, and rolls it once it can', async () => {
  await act(async () => root.render(<LiveCount value={3} />));
  expect(box.querySelector('span')?.textContent).toBe('3');
  rollingNumber.preload();
  await vi.waitFor(() => act(async () => expect(box.querySelector('i')?.textContent).toBe('3')));
  expect(box.querySelector('span')).toBeNull();
});
