// @vitest-environment jsdom
import { act, createElement, type ComponentType } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { createPart, type Part } from './part';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const Panel = ({ name }: { name: string }) => <p>{name} is here</p>;
const GONE = new TypeError('Failed to fetch dynamically imported module: /assets/Panel-old.js');

interface Asked {
  promise: Promise<ComponentType<{ name: string }>>;
  resolve: (component: ComponentType<{ name: string }>) => void;
  reject: (err: Error) => void;
}

/** A file that arrives, or does not, when the test says so. */
function file() {
  const asked: Asked[] = [];
  const load = () => {
    const next = {} as Asked;
    next.promise = new Promise((resolve, reject) => Object.assign(next, { resolve, reject }));
    asked.push(next);
    return next.promise;
  };
  return { asked, part: createPart(load) };
}

function Place({ part, isWanted = true }: { part: Part<{ name: string }>; isWanted?: boolean }) {
  const Loaded = part.use(isWanted);
  return Loaded ? createElement(Loaded, { name: 'The queue' }) : <p>waiting</p>;
}

let root: Root;
let box: HTMLDivElement;
const show = (node: React.ReactNode) =>
  act(async () => root.render(<ErrorBoundary variant="root">{node}</ErrorBoundary>));

beforeEach(() => {
  box = document.createElement('div');
  document.body.append(box);
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
});

describe('createPart', () => {
  it('is there in the first picture once it was fetched ahead', async () => {
    const { asked, part } = file();
    part.preload();
    asked[0].resolve(Panel);
    await asked[0].promise;
    const pictures: string[] = [];
    const Look = () => {
      pictures.push(part.use(true) ? 'part' : 'waiting');
      return null;
    };
    await show(<Look />);
    expect(pictures[0]).toBe('part');
    expect(pictures).not.toContain('waiting');
    expect(asked).toHaveLength(1);
  });

  it('is fetched when it is wanted, and shown as soon as it comes', async () => {
    const { asked, part } = file();
    await show(<Place part={part} isWanted={false} />);
    expect(asked).toHaveLength(0);
    await show(<Place part={part} />);
    expect(asked).toHaveLength(1);
    expect(box.textContent).toBe('waiting');
    await act(async () => asked[0].resolve(Panel));
    expect(box.textContent).toBe('The queue is here');
  });

  it('asks only once while it is on its way', async () => {
    const { asked, part } = file();
    part.preload();
    await show(<Place part={part} />);
    expect(asked).toHaveLength(1);
  });

  it('says to reload when the file is gone after an update', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { asked, part } = file();
    await show(<Place part={part} />);
    await act(async () => asked[0].reject(GONE));
    expect(box.textContent).toContain('bside may have been updated');
    expect(box.querySelector('button')?.textContent).toBe('Reload');
  });

  it('bothers nobody when only the fetching ahead failed, and tries again when it is wanted', async () => {
    const { asked, part } = file();
    await show(<Place part={part} isWanted={false} />);
    await act(async () => {
      part.preload();
      asked[0].reject(GONE);
    });
    expect(box.textContent).toBe('waiting');
    await show(<Place part={part} />);
    expect(asked).toHaveLength(2);
    await act(async () => asked[1].resolve(Panel));
    expect(box.textContent).toBe('The queue is here');
  });
});
