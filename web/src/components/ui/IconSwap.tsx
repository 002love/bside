import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { MOTION_DURATION } from '@/components/ui/motion';
import { cn } from '@/lib/utils';

const SWAP_MS = MOTION_DURATION.swapIcon * 1000;

interface Shown {
  id: string;
  icon: ReactNode;
}

/**
 * One icon turns into another: the old one fades and shrinks while the new one comes, on top of each
 * other in the nearest positioned element. In CSS, because lists have one of these in every row.
 */
export function IconSwap({ id, children }: { id: string; children: ReactNode }) {
  // They keep their places: an element that is moved on the page loses its transition.
  const [shown, setShown] = useState<readonly Shown[]>([{ id, icon: children }]);
  const [lastId, setLastId] = useState(id);
  const [hasSwapped, setHasSwapped] = useState(false);
  if (lastId !== id) {
    setLastId(id);
    setHasSwapped(true);
    if (!shown.some((item) => item.id === id)) setShown([...shown, { id, icon: children }]);
  }

  return shown.map((item) => (
    <Icon
      key={item.id}
      isOn={item.id === id}
      fadesIn={hasSwapped}
      onGone={() => setShown((all) => all.filter((other) => other.id !== item.id))}
    >
      {item.id === id ? children : item.icon}
    </Icon>
  ));
}

function Icon({
  isOn,
  fadesIn,
  onGone,
  children,
}: {
  isOn: boolean;
  fadesIn: boolean;
  onGone: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLSpanElement>(null);

  const startsHidden = useRef(fadesIn);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || !startsHidden.current) return;
    startsHidden.current = false;
    // A transition needs something to start from, which a new element does not have.
    element.style.opacity = '0';
    element.style.scale = '0.6';
    void element.offsetWidth;
    element.style.removeProperty('opacity');
    element.style.removeProperty('scale');
  }, []);

  const gone = useRef(onGone);
  useLayoutEffect(() => {
    gone.current = onGone;
  });
  useEffect(() => {
    if (isOn) return;
    const timer = window.setTimeout(() => gone.current(), SWAP_MS);
    return () => window.clearTimeout(timer);
  }, [isOn]);

  return (
    <span
      ref={ref}
      style={{ transitionDuration: `${SWAP_MS}ms` }}
      className={cn(
        'absolute inset-0 flex items-center justify-center transition-[opacity,scale] ease-[ease-in-out] motion-reduce:transition-opacity',
        !isOn && 'scale-60 opacity-0',
      )}
    >
      {children}
    </span>
  );
}
