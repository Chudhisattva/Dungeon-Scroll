const WIKI_LINK_REGEX = /\[\[([^\]]+)\]\]/g;

export function extractWikiLinks(markdown: string): string[] {
  const found = new Set<string>();
  for (const match of markdown.matchAll(WIKI_LINK_REGEX)) {
    const raw = match[1].trim();
    if (!raw) continue;
    // Support [[Target Page|Display Text]] syntax cleanly too
    const target = raw.split('|')[0].trim();
    if (target) {
      found.add(target);
    }
  }
  return Array.from(found);
}