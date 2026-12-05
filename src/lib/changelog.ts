import changelogSource from "../../CHANGELOG.md?raw";

export interface ChangelogSection {
  title: string;
  items: string[];
}

export interface ChangelogRelease {
  version: string;
  date: string | null;
  sections: ChangelogSection[];
}

export interface InlineSegment {
  text: string;
  code?: boolean;
  strong?: boolean;
}

const RELEASE_HEADING = /^##\s+\[?([^\]\s]+)\]?(?:\s*[-–—]\s*(\d{4}-\d{2}-\d{2}))?\s*$/;
const SECTION_HEADING = /^###\s+(.+?)\s*$/;
const BULLET = /^\s*-\s+(.+)$/;

/**
 * Parses the curated Keep-a-Changelog file into something the settings page
 * can render without pulling a Markdown renderer into this route. Wrapped
 * bullet lines are joined so long entries survive formatting.
 */
export function parseChangelog(source: string): ChangelogRelease[] {
  const releases: ChangelogRelease[] = [];
  let release: ChangelogRelease | null = null;
  let section: ChangelogSection | null = null;
  let currentItem: string[] | null = null;

  function flushItem() {
    if (!currentItem || !section) {
      currentItem = null;
      return;
    }
    const text = currentItem.join(" ").trim();
    if (text) section.items.push(text);
    currentItem = null;
  }

  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trimEnd();

    const releaseMatch = RELEASE_HEADING.exec(line);
    if (releaseMatch) {
      flushItem();
      release = {
        version: releaseMatch[1],
        date: releaseMatch[2] ?? null,
        sections: [],
      };
      releases.push(release);
      section = null;
      continue;
    }

    if (!release) continue;

    const sectionMatch = SECTION_HEADING.exec(line);
    if (sectionMatch) {
      flushItem();
      section = { title: sectionMatch[1], items: [] };
      release.sections.push(section);
      continue;
    }

    if (!section) continue;

    const bulletMatch = BULLET.exec(line);
    if (bulletMatch) {
      flushItem();
      currentItem = [bulletMatch[1]];
      continue;
    }

    if (!line.trim()) {
      flushItem();
      continue;
    }

    // Indented continuation of the previous bullet.
    if (currentItem) currentItem.push(line.trim());
  }

  flushItem();
  return releases;
}

export const CHANGELOG_RELEASES = parseChangelog(changelogSource);

/** The first released version, skipping an Unreleased heading. */
export const LATEST_CHANGELOG_VERSION =
  CHANGELOG_RELEASES.find((release) => /^\d/.test(release.version))?.version ?? null;

/**
 * Tiny inline formatter for `code` and **bold** spans. The file is curated
 * in-repo, but keeping this structural means no v-html is needed.
 */
export function inlineSegments(text: string): InlineSegment[] {
  const segments: InlineSegment[] = [];
  const pattern = /`([^`]+)`|\*\*([^*]+)\*\*/g;
  let lastIndex = 0;

  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > lastIndex) segments.push({ text: text.slice(lastIndex, index) });

    if (match[1] !== undefined) segments.push({ text: match[1], code: true });
    else if (match[2] !== undefined) segments.push({ text: match[2], strong: true });

    lastIndex = index + match[0].length;
  }

  if (lastIndex < text.length) segments.push({ text: text.slice(lastIndex) });
  return segments;
}
