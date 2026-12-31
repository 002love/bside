import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { Check, ChevronLeft, ChevronRight, Play, Square } from 'lucide-react';
import { clearTalk } from '@/components/dj/useDj';
import { isVoice, useDjSettings, type DjSettings } from '@/components/dj/useDjSettings';
import { useSample } from '@/components/dj/useSample';
import { Problem } from '@/components/library/Section';
import { useAnswer, type Answer } from '@/components/library/useAnswer';
import { usePlay } from '@/components/library/usePlay';
import { DotsButton } from '@/components/room/RoomMenu';
import { PopoverSurface } from '@/components/ui/popover';
import { Sheet } from '@/components/ui/Sheet';
import { useIsPhone } from '@/hooks/useIsPhone';
import { DJ_VOICES_URL, isDjVoices } from '@/lib/djApi';
import { cn } from '@/lib/utils';
import type { DjTalk, DjTalks, DjVoice, DjVoices } from '@/types/dj';
import { DJ_URI } from '@/types/library';

const LABEL = 'DJ settings';

/** Everything in the menu that takes a press can be reached with the arrows. */
const ITEM = 'button:not(:disabled)';
const ROW =
  'w-full cursor-pointer rounded-[8px] px-3 text-left hover:bg-white/[0.07] focus-visible:bg-white/[0.07] focus-visible:outline-none max-sm:active:bg-white/[0.07]';

const TALKS: { value: DjTalks; name: string; about: string }[] = [
  {
    value: 'every_set',
    name: 'Introduce each set',
    about: 'The DJ says something before and after its songs.',
  },
  {
    value: 'when_asked',
    name: "Don't break the flow",
    about: 'It only speaks when it starts or when you want something else.',
  },
];

type Page = 'menu' | 'voice' | 'talks';

/** Who the DJ is, how much it talks, and the end of the talk, behind three dots. */
export function DjMenu({ talk, className }: { talk: DjTalk; className?: string }) {
  const [isOpen, setIsOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const isPhone = useIsPhone();
  // It lives here, so that closing the menu does not forget what is on its way to Spotify.
  const settings = useDjSettings(talk);

  const close = useCallback(() => {
    // Whoever used the keyboard goes on where they were.
    if (contentRef.current?.contains(document.activeElement)) buttonRef.current?.focus();
    setIsOpen(false);
  }, []);

  // An older server knows nothing of the settings.
  const hasSettings = talk.voice !== undefined;
  const canClear = talk.turns.length > 0;
  if (!hasSettings && !canClear) return null;

  const content = (
    <div ref={contentRef} className="flex min-h-0 flex-col">
      <MenuPages
        settings={hasSettings ? settings : null}
        canClear={canClear}
        onClose={close}
      />
    </div>
  );
  return (
    <>
      <DotsButton
        ref={buttonRef}
        label={LABEL}
        popup="dialog"
        isOpen={isOpen}
        onPress={() => setIsOpen((was) => !was)}
        className={className}
      />
      {isPhone ? (
        <Sheet open={isOpen} onClose={close} title={LABEL}>
          {content}
        </Sheet>
      ) : (
        <PopoverSurface
          open={isOpen}
          onClose={close}
          anchorRef={buttonRef}
          preferredWidth={360}
          role="dialog"
          aria-label={LABEL}
          className="flex flex-col overflow-hidden"
        >
          {content}
        </PopoverSurface>
      )}
    </>
  );
}

function MenuPages({
  settings,
  canClear,
  onClose,
}: {
  settings: DjSettings | null;
  canClear: boolean;
  onClose: () => void;
}) {
  const [page, setPage] = useState<Page>('menu');
  const cameFrom = useRef<Page>('menu');
  const ref = useRef<HTMLDivElement>(null);
  const voices = useAnswer(settings ? DJ_VOICES_URL : null, isDjVoices);
  const isDjOn = usePlay().isFrom(DJ_URI);

  const open = (next: Page) => {
    cameFrom.current = page;
    setPage(next);
  };

  // The popover is hidden until it has found its place, and nothing hidden takes the focus.
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const root = ref.current;
      const from = root?.querySelector<HTMLElement>(`[data-opens="${cameFrom.current}"]`);
      const on = root?.querySelector<HTMLElement>('[aria-checked="true"]');
      (from ?? on ?? root?.querySelector<HTMLElement>(ITEM))?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [page]);

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'ArrowLeft' && page !== 'menu') {
      event.preventDefault();
      open('menu');
      return;
    }
    const by = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (!by) return;
    event.preventDefault();
    const items = [...(ref.current?.querySelectorAll<HTMLElement>(ITEM) ?? [])];
    const from = items.indexOf(document.activeElement as HTMLElement);
    items[(from + by + items.length) % items.length]?.focus();
  };

  const groups = voices.data?.languages ?? [];
  const known = groups
    .flatMap((group) => group.voices)
    .find((voice) => isVoice(voice, settings?.voice));

  return (
    <div ref={ref} onKeyDown={handleKeyDown} className="flex min-h-0 flex-col">
      {page === 'menu' || !settings ? (
        <div className="p-1.5 max-sm:px-2 max-sm:pb-3">
          {settings && (
            <>
              <Opener
                opens="voice"
                name="Voice"
                value={known?.name ?? settings.voice}
                onPress={() => open('voice')}
              />
              <Opener
                opens="talks"
                name="Talks"
                value={TALKS.find((it) => it.value === settings.talks)?.name}
                onPress={() => open('talks')}
              />
            </>
          )}
          {settings && canClear && (
            <div role="separator" className="mx-3 my-1.5 h-px bg-white/[0.08]" />
          )}
          {canClear && (
            <button
              type="button"
              onClick={() => {
                onClose();
                clearTalk();
              }}
              className={cn(ROW, 'flex min-h-11 items-center text-[14px] font-medium max-sm:text-[16px]')}
            >
              Clear the talk
            </button>
          )}
        </div>
      ) : page === 'voice' ? (
        <PageFrame
          title="Voice"
          isDjOn={isDjOn}
          isReady={!!voices.data}
          onBack={() => open('menu')}
        >
          <Voices voices={voices} picked={settings.voice} onPick={settings.pickVoice} />
        </PageFrame>
      ) : (
        <PageFrame title="Talks" isDjOn={isDjOn} isReady onBack={() => open('menu')}>
          <div role="radiogroup" aria-label="Talks">
            {TALKS.map(({ value, name, about }) => (
              <Choice
                key={value}
                name={name}
                about={about}
                isOn={settings.talks === value}
                onPick={() => settings.pickTalks(value)}
              />
            ))}
          </div>
        </PageFrame>
      )}
    </div>
  );
}

function Opener({
  opens,
  name,
  value,
  onPress,
}: {
  opens: Page;
  name: string;
  value: string | null | undefined;
  onPress: () => void;
}) {
  return (
    <button
      type="button"
      data-opens={opens}
      onClick={onPress}
      className={cn(ROW, 'flex min-h-11 items-center gap-3 text-[14px] max-sm:min-h-13 max-sm:text-[16px]')}
    >
      <span className="shrink-0 font-medium text-white">{name}</span>
      <span className="min-w-0 flex-1 truncate text-right text-[var(--ink-secondary)]">{value}</span>
      <ChevronRight aria-hidden="true" className="-mr-1 h-4 w-4 shrink-0 text-[var(--ink-secondary)]" />
    </button>
  );
}

function PageFrame({
  title,
  isDjOn,
  isReady,
  onBack,
  children,
}: {
  title: string;
  isDjOn: boolean;
  isReady: boolean;
  onBack: () => void;
  children: ReactNode;
}) {
  const scroller = useRef<HTMLDivElement>(null);

  // The one that is on is in sight, without moving the page behind.
  useLayoutEffect(() => {
    const list = scroller.current!;
    const on = list.querySelector<HTMLElement>('[aria-checked="true"]');
    if (!on) return;
    const { top, height } = on.getBoundingClientRect();
    list.scrollTop += top - list.getBoundingClientRect().top - (list.clientHeight - height) / 2;
  }, [isReady]);

  return (
    <>
      <div className="shrink-0 border-b border-[var(--hairline)] px-1.5 py-1.5 max-sm:px-2 max-sm:pt-0">
        <button
          type="button"
          aria-label={`Back from ${title}`}
          onClick={onBack}
          className={cn(ROW, 'flex min-h-11 items-center gap-2 pl-2 text-[15px] font-semibold text-white max-sm:text-[17px]')}
        >
          <ChevronLeft aria-hidden="true" className="h-[18px] w-[18px] shrink-0 text-[var(--ink-secondary)]" />
          {title}
        </button>
        {isDjOn && (
          <p className="px-3 pt-0.5 pb-1.5 text-[12.5px] leading-[17px] text-[var(--ink-secondary)] max-sm:text-[14px] max-sm:leading-[19px]">
            Changes are heard from the next set.
          </p>
        )}
      </div>
      <div
        ref={scroller}
        className="min-h-0 overflow-y-auto overscroll-contain px-1.5 pt-1.5 pb-2 max-sm:px-2 max-sm:pb-4 sm:max-h-[420px]"
      >
        {children}
      </div>
    </>
  );
}

function Voices({
  voices,
  picked,
  onPick,
}: {
  voices: Answer<DjVoices>;
  picked: string | null;
  onPick: (voice: DjVoice) => void;
}) {
  const sample = useSample();
  if (voices.error) {
    return (
      <Problem error={voices.error} thing="voices" onRetry={voices.retry} className="px-3 py-3" />
    );
  }
  if (!voices.data) {
    return (
      <p role="status" className="px-3 py-3 text-[14px] text-[var(--ink-secondary)]">
        Asking Spotify…
      </p>
    );
  }
  return (
    <div role="radiogroup" aria-label="Voice">
      {voices.data.languages.map(({ language, voices }) => (
        <div key={language} role="group" aria-label={language}>
          <div aria-hidden="true" className="px-3 pt-3 pb-1 text-[12.5px] text-[var(--ink-secondary)]">
            {language}
          </div>
          {voices.map((voice) => (
            <Choice
              key={voice.id}
              name={voice.name}
              detail={voice.accent}
              about={voice.about}
              isOn={isVoice(voice, picked)}
              onPick={() => onPick(voice)}
              action={
                voice.sample && (
                  <SampleButton
                    name={voice.name}
                    isOn={sample.on === voice.sample}
                    onPress={() => sample.toggle(voice.sample!)}
                  />
                )
              }
            />
          ))}
        </div>
      ))}
    </div>
  );
}

function Choice({
  name,
  detail,
  about,
  isOn,
  onPick,
  action,
}: {
  name: string;
  detail?: string | null;
  about?: string | null;
  isOn: boolean;
  onPick: () => void;
  action?: ReactNode;
}) {
  return (
    <div className="flex items-center">
      <button
        type="button"
        role="radio"
        aria-checked={isOn}
        onClick={() => {
          if (!isOn) onPick();
        }}
        className={cn(ROW, 'flex min-w-0 flex-1 items-center gap-3 py-2')}
      >
        <span className="min-w-0 flex-1">
          <span
            className={cn(
              'block text-[14px] leading-5 max-sm:text-[16px] max-sm:leading-[22px]',
              isOn ? 'font-bold text-[var(--accent-ember)]' : 'font-medium text-white',
            )}
          >
            {name}
            {detail && (
              <span className="pl-2 text-[12.5px] font-normal text-[var(--ink-secondary)]">
                {detail}
              </span>
            )}
          </span>
          {about && (
            <span className="block text-[12.5px] leading-[17px] text-[var(--ink-secondary)] max-sm:text-[14px] max-sm:leading-[19px]">
              {about}
            </span>
          )}
        </span>
        <Check
          aria-hidden="true"
          strokeWidth={2.75}
          className={cn('h-[18px] w-[18px] shrink-0 text-[var(--accent-ember)]', !isOn && 'invisible')}
        />
      </button>
      {action}
    </div>
  );
}

function SampleButton({ name, isOn, onPress }: { name: string; isOn: boolean; onPress: () => void }) {
  const Icon = isOn ? Square : Play;
  return (
    <button
      type="button"
      aria-label={isOn ? `Stop ${name}` : `Hear ${name}`}
      title={isOn ? 'Stop' : `Hear ${name}`}
      onClick={onPress}
      className={cn(
        'tactile-press inline-flex h-11 w-10 shrink-0 cursor-pointer items-center justify-center hover:text-white focus-visible:rounded-full focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none',
        isOn ? 'text-[var(--accent-ember)]' : 'text-[var(--ink-secondary)]',
      )}
    >
      <Icon aria-hidden="true" fill="currentColor" className={isOn ? 'h-3.5 w-3.5' : 'h-4 w-4'} />
    </button>
  );
}
