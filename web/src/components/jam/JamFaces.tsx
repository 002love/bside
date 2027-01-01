import { AnimatePresence, motion } from 'motion/react';
import { personKey, seatPeople } from '@/components/jam/rim';
import { UserAvatar } from '@/components/UserAvatar';
import { SPRING_SMOOTH } from '@/components/ui/motion';
import { isAway } from '@/lib/jamApi';
import { cn } from '@/lib/utils';
import type { JamPerson } from '@/types/jam';

const FACE = 24;
/** From one face to the next: those who listen overlap a little. */
const STEP = 19;
/** Between the group and whoever paused. */
const APART = 14;
const MOST = 6;

/** Who listens in a Jam, as one small group. Whoever paused moves away from it. */
export function JamFaces({ people }: { people: JamPerson[] }) {
  const listeners = people.filter((person) => person.sync !== null);
  if (listeners.length < 2) return null;
  const { shown, more } = seatPeople(listeners, MOST);
  const present = shown.filter((person) => !isAway(person));
  const away = shown.filter(isAway);
  const gap = present.length > 0 && away.length > 0 ? APART : 0;
  const width = (shown.length - 1) * STEP + FACE + gap;

  return (
    <span className="flex shrink-0 items-center gap-2">
      <motion.ul
        aria-label="Who listens"
        className="relative"
        style={{ height: FACE }}
        initial={false}
        animate={{ width }}
        transition={SPRING_SMOOTH}
      >
        <AnimatePresence initial={false}>
          {[...present, ...away].map((person, index) => {
            const isOff = isAway(person);
            const x = index * STEP + (isOff ? gap : 0);
            return (
              <motion.li
                key={personKey(person, index)}
                data-away={isOff || undefined}
                className="absolute top-0 left-0"
                initial={{ x, opacity: 0 }}
                animate={{ x, opacity: 1 }}
                exit={{ opacity: 0, transition: { duration: 0.15 } }}
                transition={SPRING_SMOOTH}
              >
                <UserAvatar
                  name={person.name}
                  imageUrl={person.image_url}
                  size="sm"
                  className={cn('transition-opacity duration-300', isOff && 'opacity-45')}
                />
                {isOff && <span className="sr-only">, taking a break</span>}
              </motion.li>
            );
          })}
        </AnimatePresence>
      </motion.ul>
      {more > 0 && <span className="tabular-nums">+{more}</span>}
    </span>
  );
}
