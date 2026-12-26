import { useState, type ReactNode } from 'react';
import { useThingEntries, type Thing } from '@/components/library/useThingEntries';
import {
  DotsButton,
  RoomMenu,
  RoomMenuItem,
  RoomMenuSeparator,
} from '@/components/room/RoomMenu';
import { MenuSheet } from '@/components/ui/MenuSheet';
import { useIsPhone } from '@/hooks/useIsPhone';

interface ThingMenuProps {
  thing: Thing;
  /** Its picture, which fills the box it is put into. */
  art?: ReactNode;
}

/** What else can be done with an artist, an album, a playlist or a person, behind three dots. */
export function ThingMenu({ thing, art }: ThingMenuProps) {
  const entries = useThingEntries(thing);
  const isPhone = useIsPhone();
  const [isOpen, setIsOpen] = useState(false);
  const { name } = thing;
  const label = `More about ${name}`;
  if (isPhone) {
    return (
      <>
        <DotsButton label={label} isOpen={isOpen} onPress={() => setIsOpen(true)} />
        <MenuSheet
          open={isOpen}
          items={entries}
          subject={{ name, art }}
          onClose={() => setIsOpen(false)}
        />
      </>
    );
  }
  return (
    <RoomMenu label={label}>
      {entries.map((entry) =>
        entry.type === 'divider' ? (
          <RoomMenuSeparator key={entry.id} />
        ) : (
          <RoomMenuItem
            key={entry.id}
            icon={entry.icon}
            isDangerous={entry.destructive}
            disabled={entry.disabled}
            onSelect={entry.onSelect}
          >
            {entry.label}
          </RoomMenuItem>
        ),
      )}
    </RoomMenu>
  );
}
