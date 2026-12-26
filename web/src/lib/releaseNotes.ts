import type { ReleaseNote } from '@/types/updates';

export type ParsedVersion = readonly [number, number, number];

export type InlineToken =
  | { type: 'text'; text: string }
  | { type: 'bold'; text: string }
  | { type: 'code'; text: string }
  | { type: 'link'; text: string; href: string };

export interface MediaItem {
  kind: 'image' | 'video';
  src: string;
  alt: string;
}

export type NoteBlock =
  | { type: 'subheading'; text: string }
  | { type: 'paragraph'; tokens: InlineToken[] }
  | { type: 'list'; items: InlineToken[][] }
  | { type: 'code'; text: string }
  | { type: 'table'; headers: InlineToken[][]; rows: InlineToken[][][] };

export type SectionKind = 'media' | 'text' | 'compact';

export interface NoteSection {
  heading: string | null;
  kind: SectionKind;
  blocks: NoteBlock[];
  media: MediaItem[];
}

export interface ParsedReleaseNotes {
  hasNotes: boolean;
  hasPictures: boolean;
  firstPictureUrl: string | null;
  firstHeading: string | null;
  sections: NoteSection[];
}

const COMPACT_HEADINGS = new Set(['fixed', 'fixes', 'better', 'also new']);
const VIDEO_EXT_RE = /\.(mp4|webm|mov)(?:$|[?#])/i;
const IMAGE_LINE_RE = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)$/;
const VIDEO_TAG_RE = /^<video\b[^>]*\bsrc="([^"]+)"[^>]*>(?:<\/video>)?$/i;
const BARE_ASSET_URL_RE = /^https:\/\/github\.com\/user-attachments\/assets\/[A-Za-z0-9_-]+$/;
const INLINE_RE = /(`[^`]+`|\*\*[^*\n]+\*\*|\[([^\]]+)\]\(([^)\s]+)\))/g;

/** Parses `X.Y.Z` (with optional leading `v`), or returns null. */
export function parseVersion(raw: string | null | undefined): ParsedVersion | null {
  if (!raw) return null;
  const clean = raw.trim().replace(/^v/, '');
  const parts = clean.split('.');
  if (parts.length !== 3) return null;
  const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : Number.NaN));
  if (nums.some((n) => !Number.isSafeInteger(n))) return null;
  return [nums[0], nums[1], nums[2]] as const;
}

export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return a.localeCompare(b);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

/** True for `X.Y.0` feature releases. */
export function isFeatureVersion(version: string): boolean {
  const parsed = parseVersion(version);
  return parsed !== null && parsed[2] === 0;
}

/** Only GitHub release attachments and GitHub raw content are accepted for media. */
export function isAllowedMediaUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:') return false;
    if (url.hostname === 'github.com') {
      return url.pathname.startsWith('/user-attachments/');
    }
    return (
      url.hostname === 'githubusercontent.com' ||
      url.hostname.endsWith('.githubusercontent.com')
    );
  } catch {
    return false;
  }
}

export function isSafeLinkUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

function isWhatsChangedHeading(trimmed: string): boolean {
  const lower = trimmed.toLowerCase();
  return lower === "## what's changed" || lower === '## what’s changed';
}

function isBoldOnlyLine(trimmed: string): string | null {
  if (!trimmed.startsWith('**') || !trimmed.endsWith('**') || trimmed.length <= 4) return null;
  const inner = trimmed.slice(2, -2);
  if (inner.includes('**') || inner.trim().length === 0) return null;
  return inner.trim();
}

function parseMediaLine(trimmed: string): MediaItem | null {
  const imgMatch = IMAGE_LINE_RE.exec(trimmed);
  if (imgMatch) {
    const alt = imgMatch[1].trim();
    const src = imgMatch[2].trim();
    if (!isAllowedMediaUrl(src)) return null;
    return {
      kind: VIDEO_EXT_RE.test(src) ? 'video' : 'image',
      src,
      alt,
    };
  }
  const videoTag = VIDEO_TAG_RE.exec(trimmed);
  if (videoTag) {
    const src = videoTag[1].trim();
    if (!isAllowedMediaUrl(src)) return null;
    return { kind: 'video', src, alt: '' };
  }
  if (BARE_ASSET_URL_RE.test(trimmed) && isAllowedMediaUrl(trimmed)) {
    return { kind: 'video', src: trimmed, alt: '' };
  }
  return null;
}

export function parseInline(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  let cursor = 0;
  INLINE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = INLINE_RE.exec(text)) !== null) {
    if (match.index > cursor) {
      tokens.push({ type: 'text', text: text.slice(cursor, match.index) });
    }
    const raw = match[1];
    if (raw.startsWith('`') && raw.endsWith('`')) {
      tokens.push({ type: 'code', text: raw.slice(1, -1) });
    } else if (raw.startsWith('**') && raw.endsWith('**')) {
      tokens.push({ type: 'bold', text: raw.slice(2, -2) });
    } else if (match[2] != null && match[3] != null) {
      if (isSafeLinkUrl(match[3])) {
        tokens.push({ type: 'link', text: match[2], href: match[3] });
      } else {
        tokens.push({ type: 'text', text: match[2] });
      }
    }
    cursor = match.index + raw.length;
  }
  if (cursor < text.length) {
    tokens.push({ type: 'text', text: text.slice(cursor) });
  }
  return tokens;
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return false;
  const cells = splitTableRow(trimmed);
  return cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/.test(cell.trim()));
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

/**
 * Parses GitHub release markdown into structured sections with React-ready tokens.
 * Never produces raw HTML. Cuts everything from `## What's Changed` onward.
 */
export function parseReleaseNotes(body: string): ParsedReleaseNotes {
  const lines = body.replace(/\r\n?/g, '\n').split('\n');
  const trimmedLines: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (isWhatsChangedHeading(trimmed)) break;
    if (trimmed.startsWith('**Full Changelog**:')) continue;
    trimmedLines.push(line);
  }

  interface RawSection {
    heading: string | null;
    lines: string[];
  }
  const rawSections: RawSection[] = [];
  let current: RawSection = { heading: null, lines: [] };

  for (const line of trimmedLines) {
    const h2 = /^##\s+(.+)$/.exec(line.trim());
    if (h2) {
      if (current.heading !== null || current.lines.some((l) => l.trim().length > 0)) {
        rawSections.push(current);
      }
      current = { heading: h2[1].trim(), lines: [] };
    } else {
      current.lines.push(line);
    }
  }
  if (current.heading !== null || current.lines.some((l) => l.trim().length > 0)) {
    rawSections.push(current);
  }

  const sections: NoteSection[] = [];
  for (const raw of rawSections) {
    const { blocks, media } = parseSectionLines(raw.lines);
    if (raw.heading === null && blocks.length === 0 && media.length === 0) continue;
    const isCompact =
      raw.heading !== null &&
      media.length === 0 &&
      COMPACT_HEADINGS.has(raw.heading.trim().toLowerCase());
    const kind: SectionKind = media.length > 0 ? 'media' : isCompact ? 'compact' : 'text';
    sections.push({
      heading: raw.heading,
      kind,
      blocks,
      media,
    });
  }

  let firstPictureUrl: string | null = null;
  let hasPictures = false;
  for (const section of sections) {
    for (const item of section.media) {
      hasPictures = true;
      if (item.kind === 'image' && firstPictureUrl === null) {
        firstPictureUrl = item.src;
      }
    }
  }

  const firstHeading =
    sections.find((s) => s.heading !== null)?.heading ??
    null;

  const hasNotes = sections.some(
    (s) => s.blocks.length > 0 || s.media.length > 0 || (s.heading !== null && s.heading.length > 0),
  );

  return {
    hasNotes,
    hasPictures,
    firstPictureUrl,
    firstHeading,
    sections,
  };
}

function parseSectionLines(lines: string[]): { blocks: NoteBlock[]; media: MediaItem[] } {
  const blocks: NoteBlock[] = [];
  const media: MediaItem[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (trimmed.length === 0) {
      i += 1;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: 'code', text: codeLines.join('\n') });
      continue;
    }

    // Standalone image or video line
    const mediaItem = parseMediaLine(trimmed);
    if (mediaItem) {
      media.push(mediaItem);
      i += 1;
      continue;
    }

    // Ignore disallowed standalone image/video lines so broken/untrusted images do not leak as raw text
    if (IMAGE_LINE_RE.test(trimmed) || VIDEO_TAG_RE.test(trimmed)) {
      i += 1;
      continue;
    }

    // Subheading (`### ...` or bold-only line like `**Good to know:**`)
    const h3 = /^###\s+(.+)$/.exec(trimmed);
    if (h3) {
      blocks.push({ type: 'subheading', text: h3[1].trim() });
      i += 1;
      continue;
    }
    const boldHeading = isBoldOnlyLine(trimmed);
    if (boldHeading) {
      blocks.push({ type: 'subheading', text: boldHeading });
      i += 1;
      continue;
    }

    // Pipe table
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1])
    ) {
      const headers = splitTableRow(trimmed).map(parseInline);
      i += 2;
      const rows: InlineToken[][][] = [];
      while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim().length > 0) {
        rows.push(splitTableRow(lines[i]).map(parseInline));
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // Bullet list
    if (/^[-*]\s+/.test(trimmed)) {
      const items: InlineToken[][] = [];
      while (i < lines.length) {
        const cur = lines[i].trim();
        const itemMatch = /^[-*]\s+(.+)$/.exec(cur);
        if (!itemMatch) break;
        items.push(parseInline(itemMatch[1]));
        i += 1;
      }
      blocks.push({ type: 'list', items });
      continue;
    }

    // Paragraph: collect contiguous prose lines until a blank line or another block start
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i].trim();
      if (
        cur.length === 0 ||
        cur.startsWith('```') ||
        /^###\s+/.test(cur) ||
        /^[-*]\s+/.test(cur) ||
        IMAGE_LINE_RE.test(cur) ||
        VIDEO_TAG_RE.test(cur) ||
        BARE_ASSET_URL_RE.test(cur) ||
        isBoldOnlyLine(cur) !== null ||
        (cur.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({ type: 'paragraph', tokens: parseInline(paraLines.join(' ')) });
    }
  }

  return { blocks, media };
}

/**
 * Picks the release to auto-open after an in-app Update press:
 * the newest `X.Y.0` release after `updatedFrom` up to `currentVersion` that has a picture.
 */
export function pickAutoOpenRelease(
  releases: readonly ReleaseNote[],
  currentVersion: string,
  updatedFrom: string | null | undefined,
): { release: ReleaseNote; parsed: ParsedReleaseNotes } | null {
  for (const release of releases) {
    if (compareVersions(release.version, currentVersion) > 0) continue;
    if (updatedFrom && compareVersions(release.version, updatedFrom) <= 0) continue;
    if (!isFeatureVersion(release.version)) continue;
    const parsed = parseReleaseNotes(release.body);
    if (parsed.hasNotes && parsed.hasPictures) {
      return { release, parsed };
    }
  }
  return null;
}

/**
 * Picks the newest release up to `currentVersion` (and after `updatedFrom`, if known) that has
 * handwritten notes, for the quiet post-update line.
 */
export function pickPostUpdateRelease(
  releases: readonly ReleaseNote[],
  currentVersion: string,
  updatedFrom: string | null | undefined,
): { release: ReleaseNote; parsed: ParsedReleaseNotes } | null {
  for (const release of releases) {
    if (compareVersions(release.version, currentVersion) > 0) continue;
    if (updatedFrom && compareVersions(release.version, updatedFrom) <= 0) continue;
    const parsed = parseReleaseNotes(release.body);
    if (parsed.hasNotes) {
      return { release, parsed };
    }
  }
  return null;
}

/**
 * Builds the "Other versions" list: five items, or as many as needed to reach `updatedFrom`,
 * capped at ten.
 */
export function pickOtherVersions(
  releases: readonly ReleaseNote[],
  activeVersion: string,
  updatedFrom: string | null | undefined,
): Array<{ release: ReleaseNote; summary: string }> {
  const candidates: Array<{ release: ReleaseNote; summary: string }> = [];
  for (const release of releases) {
    if (release.version === activeVersion) continue;
    const parsed = parseReleaseNotes(release.body);
    if (!parsed.hasNotes) continue;
    candidates.push({
      release,
      summary: parsed.firstHeading ?? release.name,
    });
  }

  let count = 5;
  if (updatedFrom) {
    const idx = candidates.findIndex((item) => item.release.version === updatedFrom);
    if (idx >= 0) {
      count = Math.max(5, idx + 1);
    }
  }
  return candidates.slice(0, Math.min(10, count));
}

/** Formats an ISO date as "26 December" (adding the year only when it is not the current year). */
export function formatReleaseDate(
  publishedAt: string | null | undefined,
  now: Date = new Date(),
): string | null {
  if (!publishedAt) return null;
  const date = new Date(publishedAt);
  if (Number.isNaN(date.getTime())) return null;
  const sameYear = date.getUTCFullYear() === now.getUTCFullYear();
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'long',
    ...(sameYear ? {} : { year: 'numeric' }),
    timeZone: 'UTC',
  }).format(date);
}
