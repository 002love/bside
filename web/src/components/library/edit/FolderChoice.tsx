import { useMemo, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { AnimatePresence, motion } from 'motion/react';
import { Check, Folder, ListMusic, Plus } from 'lucide-react';
import { folderChoices, moveInto } from '@/components/library/edit/folderMoves';
import { folderChoice, type FolderChoiceRequest } from '@/components/library/edit/folderRequest';
import { tellProblem } from '@/components/library/edit/notice';
import { useLibrary } from '@/components/library/useLibrary';
import { SheetHeader } from '@/components/ui/MenuSheet';
import { EASE_SMOOTH_OUT, MOTION_DURATION } from '@/components/ui/motion';
import { Sheet } from '@/components/ui/Sheet';
import { useIsPhone } from '@/hooks/useIsPhone';
import { createFolder } from '@/lib/libraryEdits';

const INDENT = 18;
const MAX_INDENTS = 5;

const ROW =
  'flex h-11 w-full cursor-pointer items-center gap-3 rounded-[8px] px-3 text-left text-[14px] text-white max-sm:h-13 max-sm:text-[16px] hover:bg-white/[0.055] focus-visible:bg-white/[0.08] focus-visible:outline-none';
const SIGN = 'h-[18px] w-[18px] shrink-0 text-[var(--ink-secondary)]';

/** The list of folders for one playlist or folder. Opened with `askFolder`. */
export function FolderChoice() {
  const request = folderChoice.use();
  const isPhone = useIsPhone();
  // The last one stays until it is out of sight.
  const [shown, setShown] = useState(request);
  if (request && request !== shown) setShown(request);
  if (isPhone) {
    return (
      <Sheet
        open={request !== null}
        onClose={folderChoice.close}
        title="Move to folder"
        header={<SheetHeader name="Move to folder" detail={shown?.name} />}
      >
        {shown && <Folders request={shown} />}
      </Sheet>
    );
  }
  return (
    <Dialog.Root open={request !== null} onOpenChange={(isOpen) => !isOpen && folderChoice.close()}>
      <AnimatePresence>
        {request && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay forceMount asChild>
              <motion.div
                className="fixed inset-0 z-[90] bg-black/60"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1, transition: { duration: MOTION_DURATION.overlayEnter } }}
                exit={{ opacity: 0, transition: { duration: MOTION_DURATION.overlayExit } }}
              />
            </Dialog.Overlay>
            <div className="pointer-events-none fixed inset-0 z-[91] flex items-center justify-center p-4">
              <Dialog.Content
                forceMount
                asChild
                // The page behind it has keys of its own.
                onKeyDown={(event) => event.stopPropagation()}
                onOpenAutoFocus={(event) => {
                  event.preventDefault();
                  const content = event.currentTarget as HTMLElement;
                  (content.querySelector<HTMLElement>('[aria-current]') ?? content).focus();
                }}
              >
                <motion.div
                  tabIndex={-1}
                  initial={{ opacity: 0, scale: 0.98 }}
                  animate={{
                    opacity: 1,
                    scale: 1,
                    transition: { duration: MOTION_DURATION.overlayEnter, ease: EASE_SMOOTH_OUT },
                  }}
                  exit={{ opacity: 0, transition: { duration: MOTION_DURATION.overlayExit } }}
                  className="pointer-events-auto flex max-h-[min(520px,100%)] w-full max-w-[340px] flex-col rounded-[14px] border border-[var(--hairline-strong)] bg-[var(--bg-popover)] shadow-[var(--shadow-popover)] outline-none"
                >
                  <div className="px-5 pt-4 pb-2">
                    <Dialog.Title className="text-[15px] font-semibold text-white">
                      Move to folder
                    </Dialog.Title>
                    <Dialog.Description className="truncate text-[13px] text-[var(--ink-secondary)]">
                      {request.name}
                    </Dialog.Description>
                  </div>
                  <Folders request={request} />
                </motion.div>
              </Dialog.Content>
            </div>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}

function Folders({ request }: { request: FolderChoiceRequest }) {
  const { data: library } = useLibrary();
  const [isNaming, setIsNaming] = useState(false);
  const choices = useMemo(
    () => folderChoices(library?.entries ?? [], request.item),
    [library, request.item],
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const by = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (!by) return;
    event.preventDefault();
    const rows = [...event.currentTarget.querySelectorAll<HTMLElement>('button, input')];
    const from = rows.indexOf(document.activeElement as HTMLElement);
    rows[(from + by + rows.length) % rows.length]?.focus();
  };
  const choose = (folder: string | null, isHere: boolean) => {
    folderChoice.close();
    if (library && !isHere) moveInto(library, request, folder);
  };
  const makeFolder = (name: string) => {
    folderChoice.close();
    createFolder(name)
      .then((id) => library && moveInto(library, request, id))
      .catch(tellProblem);
  };

  return (
    <div onKeyDown={handleKeyDown} className="flex min-h-0 flex-col p-2 pt-0">
      <ul className="min-h-0 overflow-y-auto overscroll-contain">
        {choices.map(({ id, name, depth, isHere }) => (
          <li key={id ?? ''} style={{ paddingLeft: Math.min(depth, MAX_INDENTS) * INDENT }}>
            <Choice
              icon={id === null ? <ListMusic className={SIGN} /> : <Folder className={SIGN} />}
              isHere={isHere}
              onPress={() => choose(id, isHere)}
            >
              {name}
            </Choice>
          </li>
        ))}
      </ul>
      <div className="mx-3 my-1 h-px shrink-0 bg-white/[0.08]" />
      {isNaming ? (
        <NameField onName={makeFolder} />
      ) : (
        <Choice icon={<Plus className={SIGN} />} onPress={() => setIsNaming(true)}>
          New folder
        </Choice>
      )}
    </div>
  );
}

function Choice({
  icon,
  isHere = false,
  onPress,
  children,
}: {
  icon: ReactNode;
  isHere?: boolean;
  onPress: () => void;
  children: ReactNode;
}) {
  return (
    <button type="button" aria-current={isHere || undefined} onClick={onPress} className={ROW}>
      {icon}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {isHere && (
        <Check
          aria-hidden="true"
          strokeWidth={2.5}
          className="h-[18px] w-[18px] shrink-0 text-[var(--accent-ember)]"
        />
      )}
    </button>
  );
}

/** Takes the place of the row that was pressed. Enter makes the folder. */
function NameField({ onName }: { onName: (name: string) => void }) {
  const [name, setName] = useState('');
  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim()) onName(name.trim());
  };
  return (
    <form onSubmit={handleSubmit} className="flex h-11 shrink-0 items-center gap-3 px-3 max-sm:h-13">
      <Folder aria-hidden="true" className={SIGN} />
      <input
        autoFocus
        aria-label="Name of the new folder"
        placeholder="Name of the folder"
        maxLength={100}
        value={name}
        onChange={(event) => setName(event.target.value)}
        className="h-9 min-w-0 flex-1 bg-transparent text-[14px] text-white placeholder:text-[var(--ink-muted)] focus:outline-none"
      />
      <button
        type="submit"
        disabled={!name.trim()}
        className="h-9 shrink-0 cursor-pointer rounded-[6px] px-1 text-[14px] font-medium text-white focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] focus-visible:outline-none disabled:cursor-default disabled:text-[var(--ink-muted)]"
      >
        Add
      </button>
    </form>
  );
}
