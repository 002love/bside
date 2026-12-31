import { useEffect, useRef, useState, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  Download,
  Send,
  Server,
  ShieldAlert,
  Terminal,
  X,
} from 'lucide-react';
import { AppleIcon, LinuxIcon, WindowsIcon } from '@/components/demo/systemIcons';
import { CopyButton } from '@/components/settings/CopyButton';
import { EASE_SMOOTH_OUT, MOTION_DURATION } from '@/components/ui/motion';
import { copyText } from '@/lib/clipboard';
import {
  detectSystem,
  downloadLink,
  fetchInstallers,
  isIntelMac,
  type Installer,
  type InstallerFile,
  type InstallerFiles,
  type System,
} from '@/lib/download';
import {
  INSTALL_APP_UNIX_COMMAND,
  INSTALL_APP_WINDOWS_COMMAND,
  INSTALL_APP_WINGET_COMMAND,
  INSTALL_URL,
  LATEST_RELEASE_URL,
  REPO_URL,
} from '@/lib/project';
import { cn } from '@/lib/utils';

const TITLE_CLASS =
  'font-display pr-12 text-[26px] leading-tight font-bold tracking-[-0.035em] text-white outline-none';
const BUTTON_CLASS =
  'tactile-press inline-flex h-10 cursor-pointer items-center justify-center gap-2 rounded-full px-4 text-[14px] font-semibold whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70';
const QUIET_CLASS = cn(BUTTON_CLASS, 'bg-[#24242b] text-white hover:bg-[#30303a]');
const BRIGHT_CLASS = cn(BUTTON_CLASS, 'bg-white text-[#09090b] hover:bg-white/90');
const LINK_CLASS =
  'rounded-[4px] font-medium text-white underline decoration-white/35 underline-offset-4 hover:decoration-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70';

type DesktopSystem = Exclude<System, 'phone'>;

type Row = {
  system: DesktopSystem;
  name: string;
  note: string;
  icon: ReactNode;
  installers: { id: Installer; label: string }[];
};

const ROWS: Row[] = [
  {
    system: 'windows',
    name: 'Windows',
    note: 'Windows 10 and 11',
    icon: <WindowsIcon />,
    installers: [{ id: 'windows', label: 'Download' }],
  },
  {
    system: 'mac',
    name: 'Mac',
    note: 'See which chip you have in the Apple menu, About This Mac',
    icon: <AppleIcon />,
    installers: [
      { id: 'mac-arm', label: 'Apple M chip' },
      { id: 'mac-intel', label: 'Intel' },
    ],
  },
  {
    system: 'linux',
    name: 'Linux',
    note: 'Ubuntu and Debian, Fedora, Arch, or any other',
    icon: <LinuxIcon />,
    installers: [
      { id: 'deb', label: '.deb' },
      { id: 'rpm', label: '.rpm' },
      { id: 'arch', label: 'Arch' },
      { id: 'appimage', label: 'AppImage' },
    ],
  },
];

const QUICK_INSTALL: Record<
  DesktopSystem,
  {
    label: string;
    prompt: ReactNode;
    command: string;
    note: string;
    fallback?: { prompt: string; command: string };
  }
> = {
  mac: {
    label: 'Mac',
    prompt: (
      <>
        Open <Name>Terminal</Name>, paste and press <Name>Return</Name>.
      </>
    ),
    command: INSTALL_APP_UNIX_COMMAND,
    note: 'Picks Apple Silicon or Intel automatically, installs to Applications, and skips the macOS warning.',
  },
  windows: {
    label: 'Windows',
    prompt: (
      <>
        Open <Name>PowerShell</Name>, paste and press <Name>Enter</Name>.
      </>
    ),
    command: INSTALL_APP_WINGET_COMMAND,
    note: 'Installs from the Windows Package Manager, without browser download warnings. Then open bside from the Start menu.',
    fallback: {
      prompt: 'No winget, or you want the newest release right away? Run this instead:',
      command: INSTALL_APP_WINDOWS_COMMAND,
    },
  },
  linux: {
    label: 'Linux',
    prompt: (
      <>
        Open a terminal, paste and press <Name>Enter</Name>.
      </>
    ),
    command: INSTALL_APP_UNIX_COMMAND,
    note: 'Picks the right package for Ubuntu/Debian, Fedora, Arch, or AppImage automatically.',
  },
};

const QUICK_SYSTEMS: DesktopSystem[] = ['mac', 'windows', 'linux'];

const MAC_GATEKEEPER_COMMAND = 'xattr -cr /Applications/bside.app';

function Command({ children, label = 'Copy' }: { children: string; label?: string }) {
  return (
    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-[var(--hairline-strong)] bg-[#0c0c0f] px-3.5 py-2.5">
      <code className="min-w-0 flex-1 font-mono text-[13px] leading-snug break-all text-white select-all">
        {children}
      </code>
      <CopyButton look="button" text={children} label={label} />
    </div>
  );
}

/** Calm, visible callout for the macOS Gatekeeper / Windows SmartScreen prompt. */
function SecurityNotice({
  title,
  children,
  className,
}: {
  title: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      role="note"
      className={cn(
        'rounded-[14px] border border-[color-mix(in_srgb,var(--warning)_26%,transparent)] bg-[color-mix(in_srgb,var(--warning)_6%,#141418)] px-4 py-3.5 text-[14px] leading-relaxed text-[var(--ink-secondary)]',
        className,
      )}
    >
      <div className="flex items-start gap-2.5">
        <ShieldAlert
          aria-hidden="true"
          className="mt-0.5 h-4 w-4 shrink-0 text-[var(--warning)]"
        />
        <div className="min-w-0 flex-1 text-pretty">
          <p className="font-semibold text-white">{title}</p>
          <div className="mt-1">{children}</div>
        </div>
      </div>
    </div>
  );
}

/** The name of a button or place on the visitor's screen, easy to spot in the text. */
function Name({ children }: { children: string }) {
  return <strong className="font-semibold text-white">{children}</strong>;
}

const SIGN_IN = (
  <>
    Open bside and press <Name>Continue with Spotify</Name>.
  </>
);
const RUN_IN_FOLDER = 'Open a terminal in the folder with the file and run:';
const INSTALL_COMMANDS = {
  deb: 'apt install',
  rpm: 'dnf install',
  arch: 'pacman -U',
};

/** What to do with the file, with the warnings that Windows and macOS are going to show. */
function installSteps(installer: Installer, { name }: InstallerFile): ReactNode[] {
  switch (installer) {
    case 'windows':
      return [
        <>
          Open the file you just downloaded. If your browser holds it back, open the menu next to it
          in the list of downloads and choose <Name>Keep</Name>.
        </>,
        <>
          When Windows says “Windows protected your PC”, press <Name>More info</Name>, then{' '}
          <Name>Run anyway</Name>.
        </>,
        SIGN_IN,
      ];
    case 'mac-arm':
    case 'mac-intel':
      return [
        <>
          Open the downloaded file and drag bside into <Name>Applications</Name>.
        </>,
        <>
          Open <Name>Terminal</Name> and run this once to clear macOS quarantine:
          <Command>{MAC_GATEKEEPER_COMMAND}</Command>
        </>,
        <>
          Open bside from <Name>Applications</Name> and press <Name>Continue with Spotify</Name>.
        </>,
      ];
    case 'deb':
    case 'rpm':
    case 'arch':
      return [
        <>
          {RUN_IN_FOLDER}
          <Command>{`sudo ${INSTALL_COMMANDS[installer]} ./${name}`}</Command>
        </>,
        SIGN_IN,
      ];
    case 'appimage':
      return [
        <>
          {RUN_IN_FOLDER}
          <Command>{`chmod +x ${name} && ./${name}`}</Command>
        </>,
        <>
          In bside, press <Name>Continue with Spotify</Name>.
        </>,
      ];
  }
}

function installNotice(installer: Installer): ReactNode {
  switch (installer) {
    case 'windows':
      return (
        <SecurityNotice
          title="Windows may show “Windows protected your PC”"
          className="mt-5"
        >
          bside isn’t signed yet, so SmartScreen warns on first launch. Choose{' '}
          <Name>More info</Name> → <Name>Run anyway</Name> to install.
        </SecurityNotice>
      );
    case 'mac-arm':
    case 'mac-intel':
      return (
        <SecurityNotice
          title="macOS may say bside is damaged because it isn’t notarized yet"
          className="mt-5"
        >
          Drag bside to <Name>Applications</Name>, run the command below once in{' '}
          <Name>Terminal</Name>, then open it normally.
        </SecurityNotice>
      );
    default:
      return null;
  }
}

function QuickInstall({
  initialSystem,
  onOpenApp,
}: {
  initialSystem: DesktopSystem;
  onOpenApp?: () => void;
}) {
  const [selected, setSelected] = useState<DesktopSystem>(initialSystem);
  const info = QUICK_INSTALL[selected];

  return (
    <section
      aria-label="Install in one command"
      className="mt-5 rounded-[16px] border border-[var(--hairline-strong)] bg-[#17171c] p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[14px] font-semibold text-white">
          <Terminal aria-hidden="true" className="h-4 w-4 text-[var(--ink-secondary)]" />
          <span>Install in one command</span>
        </div>
        <div role="group" aria-label="Operating system" className="flex items-center gap-1">
          {QUICK_SYSTEMS.map((os) => {
            const active = os === selected;
            return (
              <button
                key={os}
                type="button"
                aria-pressed={active}
                onClick={() => setSelected(os)}
                className={cn(
                  'tactile-press cursor-pointer rounded-full px-3 py-1 text-[12.5px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70',
                  active
                    ? 'bg-white text-[#09090b]'
                    : 'text-[var(--ink-secondary)] hover:bg-white/8 hover:text-white',
                )}
              >
                {QUICK_INSTALL[os].label}
              </button>
            );
          })}
        </div>
      </div>

      <p className="mt-3 text-[14px] leading-snug text-[var(--ink-secondary)]">{info.prompt}</p>
      <Command key={selected}>{info.command}</Command>
      <p className="mt-2.5 text-[13px] leading-relaxed text-pretty text-[var(--ink-secondary)]">
        {info.note}
      </p>
      {info.fallback && (
        <>
          <p className="mt-3 text-[13px] leading-relaxed text-pretty text-[var(--ink-secondary)]">
            {info.fallback.prompt}
          </p>
          <Command key={`${selected}-fallback`}>{info.fallback.command}</Command>
        </>
      )}
      {onOpenApp && (
        <button type="button" onClick={onOpenApp} className={cn(BRIGHT_CLASS, 'mt-3.5')}>
          Installed? Open bside
        </button>
      )}
    </section>
  );
}

/** On a phone there is nothing to install, so the page goes to the computer instead. */
function OnPhone() {
  const ref = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);
  const send = async () => {
    const url = downloadLink();
    if (navigator.share) {
      // Rejects when the person closes the share sheet.
      await navigator.share({ title: 'bside', url }).catch(() => undefined);
      return;
    }
    setCopied(await copyText(url, ref.current ?? undefined));
  };
  return (
    <div ref={ref}>
      <Dialog.Title className={TITLE_CLASS}>bside runs on a computer</Dialog.Title>
      <p className="mt-2 text-[15px] leading-relaxed text-pretty text-[var(--ink-secondary)]">
        Open this page on your Windows, Mac or Linux computer to install it. bside is free, and you
        need Spotify Premium.
      </p>
      <button type="button" onClick={() => void send()} className={cn(BRIGHT_CLASS, 'mt-6')}>
        {copied ? <Check className="h-4 w-4" /> : <Send className="h-4 w-4" />}
        {copied ? 'Link copied' : 'Send the link to my computer'}
      </button>
    </div>
  );
}

function Choice({
  system,
  files,
  failed,
  onDownload,
  onOpenApp,
}: {
  system: DesktopSystem | null;
  files: InstallerFiles;
  failed: boolean;
  onDownload: (installer: Installer, file: InstallerFile) => void;
  onOpenApp?: () => void;
}) {
  const [intel, setIntel] = useState(false);
  useEffect(() => {
    let gone = false;
    if (system === 'mac') void isIntelMac().then((answer) => !gone && setIntel(answer));
    return () => {
      gone = true;
    };
  }, [system]);

  const suggested: Partial<Record<DesktopSystem, Installer>> = {
    windows: 'windows',
    mac: intel ? 'mac-intel' : 'mac-arm',
  };
  // The visitor's own system comes first.
  const rows = [...ROWS].sort(
    (a, b) => Number(b.system === system) - Number(a.system === system),
  );

  return (
    <>
      <Dialog.Title className={TITLE_CLASS}>Get bside</Dialog.Title>
      <p className="mt-2 text-[15px] leading-relaxed text-pretty text-[var(--ink-secondary)]">
        Free and open source. You need Spotify Premium.
      </p>

      <QuickInstall initialSystem={system ?? 'mac'} onOpenApp={onOpenApp} />

      <p className="mt-6 text-[13px] font-semibold tracking-[0.02em] text-[var(--ink-secondary)]">
        Or download an installer
      </p>
      <ul className="mt-2 divide-y divide-[var(--hairline)] border-y border-[var(--hairline)]">
        {rows.map((row) => (
          <li
            key={row.system}
            className="flex flex-wrap items-center gap-x-4 gap-y-3 py-4 text-white"
          >
            {row.icon}
            <div className="min-w-0 flex-1">
              <h3 className="text-[16px] font-semibold tracking-[-0.01em]">{row.name}</h3>
              <p className="mt-0.5 text-[14px] leading-snug text-pretty text-[var(--ink-secondary)]">
                {row.note}
              </p>
            </div>
            <div
              className={cn(
                'flex flex-wrap gap-2',
                // Next to more than two buttons the text would be a narrow column.
                row.installers.length > 2 ? 'w-full pl-10' : 'max-sm:w-full max-sm:pl-10',
              )}
            >
              {row.installers.map(({ id, label }) => {
                const file = files[id];
                return (
                  <a
                    key={id}
                    href={file?.url ?? LATEST_RELEASE_URL}
                    {...(file ? {} : { target: '_blank', rel: 'noopener noreferrer' })}
                    onClick={() => file && onDownload(id, file)}
                    aria-label={`Download for ${row.name}${label === 'Download' ? '' : `, ${label}`}`}
                    className={
                      row.system === system && suggested[system] === id
                        ? BRIGHT_CLASS
                        : QUIET_CLASS
                    }
                  >
                    <Download className="h-4 w-4" />
                    {label}
                  </a>
                );
              })}
            </div>
          </li>
        ))}
        <li className="flex flex-wrap items-center gap-x-4 gap-y-3 py-4 text-white">
          <Server className="h-6 w-6 shrink-0" />
          <div className="min-w-0 flex-1">
            <h3 className="text-[16px] font-semibold tracking-[-0.01em]">Home server</h3>
            <p className="mt-0.5 text-[14px] leading-snug text-[var(--ink-secondary)]">
              Runs day and night, with Docker
            </p>
          </div>
          <a
            href={`${REPO_URL}/blob/main/docs/docker.md`}
            target="_blank"
            rel="noopener noreferrer"
            className={QUIET_CLASS}
          >
            Guide
            <ArrowUpRight className="h-4 w-4" />
          </a>
        </li>
      </ul>

      <p className="mt-5 text-[14px] leading-relaxed text-[var(--ink-secondary)]">
        {failed && 'GitHub isn’t answering, so the buttons open its download page. '}
        <a href={INSTALL_URL} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
          Other ways to install
        </a>
      </p>
    </>
  );
}

function AfterDownload({
  installer,
  file,
  onBack,
}: {
  installer: Installer;
  file: InstallerFile;
  onBack: () => void;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus({ preventScroll: true }), []);
  const notice = installNotice(installer);
  return (
    <>
      <Dialog.Title
        ref={headingRef}
        tabIndex={-1}
        className={TITLE_CLASS}
      >
        bside is downloading
      </Dialog.Title>
      <p className="mt-2 text-[15px] leading-relaxed text-[var(--ink-secondary)]">
        Nothing happened?{' '}
        <a href={file.url} className={LINK_CLASS}>
          Download it again
        </a>
      </p>
      {notice}
      <ol className="mt-6 space-y-5">
        {installSteps(installer, file).map((step, index) => (
          <li key={index} className="flex gap-4 text-[16px] leading-relaxed text-white">
            <span className="w-4 shrink-0 font-semibold text-[var(--accent-ember)] tabular-nums">
              {index + 1}
            </span>
            <div className="min-w-0 flex-1 text-pretty">{step}</div>
          </li>
        ))}
      </ol>
      <button type="button" onClick={onBack} className={cn(QUIET_CLASS, 'mt-7')}>
        <ArrowLeft className="h-4 w-4" />
        Other systems
      </button>
    </>
  );
}

function DownloadPages({ onOpenApp }: { onOpenApp?: () => void }) {
  const [system] = useState(() => detectSystem());
  const [files, setFiles] = useState<InstallerFiles>({});
  const [failed, setFailed] = useState(false);
  const [chosen, setChosen] = useState<{ installer: Installer; file: InstallerFile } | null>(null);

  useEffect(() => {
    if (system === 'phone') return;
    let gone = false;
    fetchInstallers().then(
      (found) => !gone && setFiles(found),
      () => !gone && setFailed(true),
    );
    return () => {
      gone = true;
    };
  }, [system]);

  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div
        key={chosen ? 'after' : 'choice'}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: MOTION_DURATION.swap, ease: EASE_SMOOTH_OUT }}
      >
        {system === 'phone' ? (
          <OnPhone />
        ) : chosen ? (
          <AfterDownload {...chosen} onBack={() => setChosen(null)} />
        ) : (
          <Choice
            system={system}
            files={files}
            failed={failed}
            onDownload={(installer, file) => setChosen({ installer, file })}
            onOpenApp={onOpenApp}
          />
        )}
      </motion.div>
    </AnimatePresence>
  );
}

/** Where visitors get bside: a one-line install command or a file for their system. */
export function DownloadDialog({
  open,
  onClose,
  onOpenApp,
}: {
  open: boolean;
  onClose: () => void;
  onOpenApp?: () => void;
}) {
  const openerRef = useRef<HTMLElement | null>(null);
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay forceMount asChild>
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1, transition: { duration: MOTION_DURATION.overlayEnter } }}
                exit={{ opacity: 0, transition: { duration: MOTION_DURATION.overlayExit } }}
                className="fixed inset-0 z-[96] bg-black/72"
              />
            </Dialog.Overlay>
            <div className="pointer-events-none fixed inset-0 z-[97] flex items-end justify-center sm:items-center sm:p-8">
              <Dialog.Content
                forceMount
                asChild
                aria-describedby={undefined}
                onOpenAutoFocus={(event) => {
                  // The dialog itself takes the focus, so that no button looks chosen already.
                  event.preventDefault();
                  openerRef.current =
                    document.activeElement instanceof HTMLElement ? document.activeElement : null;
                  (event.currentTarget as HTMLElement).focus({ preventScroll: true });
                }}
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  if (openerRef.current?.isConnected) {
                    openerRef.current.focus({ preventScroll: true });
                  }
                }}
              >
                <motion.div
                  initial={{ opacity: 0, y: 14 }}
                  animate={{
                    opacity: 1,
                    y: 0,
                    transition: { duration: MOTION_DURATION.overlayEnter, ease: EASE_SMOOTH_OUT },
                  }}
                  exit={{
                    opacity: 0,
                    y: 14,
                    transition: { duration: MOTION_DURATION.overlayExit, ease: EASE_SMOOTH_OUT },
                  }}
                  className="pointer-events-auto relative max-h-[92dvh] w-full max-w-[620px] overflow-y-auto overscroll-contain rounded-t-[20px] border border-[var(--hairline-strong)] bg-[#111114] p-6 pb-[max(2rem,calc(env(safe-area-inset-bottom)+0.5rem))] text-white shadow-[0_30px_80px_-20px_rgba(0,0,0,0.9)] outline-none sm:rounded-[20px] sm:p-8"
                >
                  <DownloadPages onOpenApp={onOpenApp} />
                  <Dialog.Close
                    aria-label="Close"
                    className="tactile-press absolute top-4 right-4 inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-full text-[var(--ink-secondary)] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 sm:top-6 sm:right-6"
                  >
                    <X className="h-5 w-5" />
                  </Dialog.Close>
                </motion.div>
              </Dialog.Content>
            </div>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}
