import { useEffect, useState } from 'react';
import { fetchEmbedSettings } from '@/lib/embedsApi';
import { isSameMachine } from '@/lib/onboarding';
import { bsideHostname } from '@/lib/server';

/**
 * Whether this is `bside demo` on a public address, seen by people who don't have bside yet.
 * On your own computer the demo stays plain. `null` until the server has answered.
 */
export function usePublicDemo(): boolean | null {
  const [demo, setDemo] = useState<boolean | null>(() =>
    isSameMachine(bsideHostname()) ? false : null,
  );
  useEffect(() => {
    if (demo !== null) return;
    let gone = false;
    fetchEmbedSettings().then(
      (response) => !gone && setDemo(response.demo_mode),
      () => !gone && setDemo(false),
    );
    return () => {
      gone = true;
    };
  }, [demo]);
  return demo;
}
