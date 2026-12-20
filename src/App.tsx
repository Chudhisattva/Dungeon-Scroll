import React, { useEffect, useState } from 'react';
import {
  db,
  ensureDefaultSettings,
  type AppSettings,
  type CampaignProfile,
  type CloudProvider,
  type WikiCategory,
  type WikiPage,
} from './db/database';
import { extractWikiLinks } from './rag/linkParser';
import {
  indexWikiPage,
  onIndexStatus,
  reindexCampaignPages,
  searchWikiContext,
  type RetrievedContext,
} from './rag/indexer';
import {
  PROVIDER_PRESETS,
  sendScholarChat,
  type ChatMessage,
} from './llm/providers';

const CATEGORIES: WikiCategory[] = [
  'Overworld/Lore',
  'Locations',
  'Factions',
  'NPCs',
  'Monsters',
  'Characters',
  'Points of Interest',
];

type AppScreen = 'home' | 'workspace';
type NavView = 'scribe' | 'scholar' | 'options';

const THEME = {
  bgOverlay:
    'linear-gradient(180deg, rgba(12, 9, 7, 0.72) 0%, rgba(15, 11, 8, 0.86) 100%)',
  surface: 'rgba(20, 15, 12, 0.86)',
  surfaceElevated: 'rgba(31, 23, 17, 0.9)',
  surfaceInset: 'rgba(12, 9, 7, 0.78)',
  border: '#5c4732',
  borderSubtle: '#3b2d20',
  text: '#f5efe6',
  textMuted: '#c7b8a5',
  textDim: '#968672',
  accent: '#eab308',
  accentSoft: 'rgba(234, 179, 8, 0.16)',
  link: '#fbbf24',
  linkMissing: '#fb923c',
  primaryBtn: '#b45309',
  tealBtn: '#0f766e',
  saveBtn: '#15803d',
  dangerBtn: '#7f1d1d',
  dangerText: '#fecaca',
};

function normalizeCategory(raw: unknown): WikiCategory {
  if (typeof raw === 'string') {
    if ((CATEGORIES as string[]).includes(raw)) {
      return raw as WikiCategory;
    }
    const lower = raw.trim().toLowerCase();
    if (lower === 'lore' || lower === 'overworld') return 'Overworld/Lore';
    if (lower === 'location' || lower === 'locations') return 'Locations';
    if (lower === 'faction' || lower === 'factions') return 'Factions';
    if (lower === 'npc' || lower === 'npcs') return 'NPCs';
    if (lower === 'monster' || lower === 'monsters') return 'Monsters';
    if (lower === 'character' || lower === 'characters' || lower === 'pc' || lower === 'pcs') {
      return 'Characters';
    }
    if (
      lower === 'point of interest' ||
      lower === 'points of interest' ||
      lower === 'poi'
    ) {
      return 'Points of Interest';
    }
  }
return 'Overworld/Lore';
}

function formatScholarMarkdown(rawText: string) {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return (
      <span style={{ color: THEME.textMuted, fontStyle: 'italic' }}>
        (No text returned by Scholar.)
      </span>
    );
  }

  const renderInlineBold = (line: string, keyPrefix: string) => {
    const tokens = line.split(/(\*\*[^*]+\*\*)/g);
    return tokens.map((token, i) => {
      if (token.startsWith('**') && token.endsWith('**') && token.length > 4) {
        return <strong key={`${keyPrefix}-b-${i}`}>{token.slice(2, -2)}</strong>;
      }
      return <React.Fragment key={`${keyPrefix}-t-${i}`}>{token}</React.Fragment>;
    });
  };

  const lines = trimmed.split('\n');
  const blocks: React.ReactNode[] = [];
  let bulletItems: string[] = [];

  const flushBullets = (keyBase: string) => {
    if (bulletItems.length === 0) return;
    blocks.push(
      <ul
        key={`${keyBase}-ul`}
        style={{
          margin: '0.35rem 0',
          paddingLeft: '1.25rem',
          textAlign: 'left',
        }}
      >
        {bulletItems.map((item, idx) => (
          <li key={`${keyBase}-li-${idx}`} style={{ marginBottom: '0.2rem' }}>
            {renderInlineBold(item, `${keyBase}-li-${idx}`)}
          </li>
        ))}
      </ul>
    );
    bulletItems = [];
  };

  lines.forEach((line, idx) => {
    const headingMatch = line.match(/^\s*(#{2,4})\s+(.*)$/);
    const bulletMatch = line.match(/^\s*(?:[-*•]+\s+)+(.*)$/);

    if (headingMatch) {
      flushBullets(`line-${idx}`);
      const level = headingMatch[1].length;
      const headingText = headingMatch[2].trim();
      blocks.push(
        <div
          key={`h-${idx}`}
          style={{
            marginTop: idx === 0 ? 0 : '0.65rem',
            marginBottom: '0.25rem',
            fontFamily: 'Georgia, "Times New Roman", serif',
            fontWeight: 700,
            fontSize: level <= 2 ? '1.1rem' : '1rem',
            color: THEME.link,
            textAlign: 'left',
          }}
        >
          {renderInlineBold(headingText, `h-${idx}`)}
        </div>
      );
    } else if (bulletMatch) {
      const cleanedItem = bulletMatch[1].replace(/^(?:[-*•]+\s*)+/, '').trim();
      bulletItems.push(cleanedItem);
    } else {
      flushBullets(`line-${idx}`);
      if (line.trim() === '') {
        blocks.push(<div key={`sp-${idx}`} style={{ height: '0.45rem' }} />);
      } else {
        blocks.push(
          <div key={`p-${idx}`} style={{ textAlign: 'left' }}>
            {renderInlineBold(line, `p-${idx}`)}
          </div>
        );
      }
    }
  });

  flushBullets('end');

  return <div style={{ lineHeight: 1.55, textAlign: 'left' }}>{blocks}</div>;
}

export default function App() {
  const [screen, setScreen] = useState<AppScreen>('home');
  const [campaigns, setCampaigns] = useState<CampaignProfile[]>([]);
  const [isCommittingLore, setIsCommittingLore] = useState(false);
  const [activeCampaignId, setActiveCampaignId] = useState<number | null>(null);
  const [newCampaignName, setNewCampaignName] = useState('');
  const [isCreatingCampaign, setIsCreatingCampaign] = useState(false);

  const [activeView, setActiveView] = useState<NavView>('scribe');

  // Campaign wiki state
  const [pages, setPages] = useState<WikiPage[]>([]);
  const [chunkCount, setChunkCount] = useState(0);
  const [selectedPageId, setSelectedPageId] = useState<number | null>(null);
  const [pageHistory, setPageHistory] = useState<number[]>([]);

  function openWikiPage(nextPageId: number | null) {
    if (
      nextPageId !== null &&
      selectedPageId !== null &&
      selectedPageId !== nextPageId
    ) {
      setPageHistory((prev) => [...prev, selectedPageId]);
    }
    setSelectedPageId(nextPageId);
  }

  function handleWikiBack() {
    setPageHistory((prev) => {
      if (prev.length === 0) return prev;
      const next = [...prev];
      const previousPageId = next.pop()!;
      setSelectedPageId(previousPageId);
      return next;
    });
  }
  const [isEditing, setIsEditing] = useState(false);

  // Expanded categories in Wiki Scribe accordion
  const [expandedCategories, setExpandedCategories] = useState<
    Record<WikiCategory, boolean>
  >({
    'Overworld/Lore': true,
    Locations: true,
    Factions: false,
    NPCs: true,
    Monsters: false,
    Characters: true,
    'Points of Interest': false,
  });

// Custom campaign categories (persisted per campaign in localStorage)
  const [customCategories, setCustomCategories] = useState<
    { name: string; hint?: string }[]
  >([]);
  const [isAddingCategory, setIsAddingCategory] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState('');
  const [newCategoryHint, setNewCategoryHint] = useState('');
  const [editingCategoryName, setEditingCategoryName] = useState<string | null>(null);
  const [editCategoryName, setEditCategoryName] = useState('');
  const [editCategoryHint, setEditCategoryHint] = useState('');


  // Wiki Scribe quick lookup state
  const [quickQuery, setQuickQuery] = useState('');
  const [quickSnapshot, setQuickSnapshot] = useState('');
  const [quickMatches, setQuickMatches] = useState<RetrievedContext[]>([]);
  const [isQuickSearching, setIsQuickSearching] = useState(false);

  // Wiki editor form state
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<WikiCategory>('NPCs');
  const [summary, setSummary] = useState('');
  const [body, setBody] = useState('');
  const [tagsInput, setTagsInput] = useState('');
  const [unlinkedMentions, setUnlinkedMentions] = useState<string[]>([]);

  // Scholar Chat state
  const [chatHistory, setChatHistory] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      content:
        'Welcome Dungeon Master',
    },
  ]);
  const [chatInput, setChatInput] = useState('');
  const [isChatting, setIsChatting] = useState(false);

  // Indexer & Options state
  const [indexStatus, setIndexStatus] = useState('Local index idle.');
  const [isIndexing, setIsIndexing] = useState(false);
  const [fontScale, setFontScale] = useState<'normal' | 'large'>('normal');
  const [settings, setSettings] = useState<AppSettings>({
    id: 'default',
    provider: 'gemini',
    apiKey: '',
    model: 'gemini-3.5-flash-lite',
    localEmbeddingModel: 'Xenova/all-MiniLM-L6-v2',
  });
  const [statusBanner, setStatusBanner] = useState('');
  const [isTestingKey, setIsTestingKey] = useState(false);
  const [keyTestResult, setKeyTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  
  interface ExtractedWikiPage {
  title: string;
  category: string; 
  summary?: string;
  body: string;
  tags?: string[];
}

const normalizeWikiCategory = (rawCategory?: string): WikiCategory => {
  const key = (rawCategory || '').trim().toLowerCase();
  const map: Record<string, WikiCategory> = {
    'overworld/lore': 'Overworld/Lore',
    lore: 'Overworld/Lore',
    overworld: 'Overworld/Lore',
    history: 'Overworld/Lore',
    'world lore': 'Overworld/Lore',
    myth: 'Overworld/Lore',

    location: 'Locations',
    locations: 'Locations',
    place: 'Locations',
    region: 'Locations',
    town: 'Locations',
    city: 'Locations',

    faction: 'Factions',
    factions: 'Factions',
    organization: 'Factions',
    guild: 'Factions',

    npc: 'NPCs',
    npcs: 'NPCs',

    monster: 'Monsters',
    monsters: 'Monsters',
    creature: 'Monsters',

    character: 'Characters',
    characters: 'Characters',
    pc: 'Characters',
    pcs: 'Characters',

    'point of interest': 'Points of Interest',
    'points of interest': 'Points of Interest',
    poi: 'Points of Interest',
    landmark: 'Points of Interest',
    cache: 'Points of Interest',
    treasure: 'Points of Interest',
    ruin: 'Points of Interest',
    'quest hook': 'Points of Interest',
    'potential quest': 'Points of Interest',
    quest: 'Points of Interest',
    rumor: 'Points of Interest',
    rumour: 'Points of Interest',
    lead: 'Points of Interest',
    hook: 'Points of Interest',
  };
  return map[key] || 'Overworld/Lore';
};

const resolveExtractedCategory = (
  rawCategory: string | undefined,
  activeCustom: { name: string; hint?: string }[]
): string => {
  const cleaned = (rawCategory || '').trim();
  if (!cleaned) return 'Overworld/Lore';

  const lower = cleaned.toLowerCase();
  const singular =
    lower.endsWith('s') && lower.length > 3 ? lower.slice(0, -1) : lower;

  for (const item of activeCustom) {
    const cLower = item.name.trim().toLowerCase();
    const cSingular =
      cLower.endsWith('s') && cLower.length > 3 ? cLower.slice(0, -1) : cLower;

    if (lower === cLower || singular === cLower || lower === cSingular) {
      return item.name.trim();
    }
  }

  return normalizeWikiCategory(cleaned);
};

const resolveExtractedCategories = (
  item: { category?: string; categories?: string[] },
  activeCustom: { name: string; hint?: string }[]
): WikiCategory[] => {
  const rawList: string[] = [];

  if (Array.isArray(item.categories)) {
    rawList.push(...item.categories);
  }
  if (typeof item.category === 'string' && item.category.trim()) {
    rawList.push(item.category);
  }

  const resolved = rawList
    .map((entry) => resolveExtractedCategory(entry, activeCustom))
    .filter(Boolean) as WikiCategory[];

  const unique = Array.from(new Set(resolved));
  return unique.length > 0 ? unique : ['Overworld/Lore'];
};

const findMatchingExistingPage = (
  candidateTitle: string,
  candidateCategories: WikiCategory[],
  candidatePages: WikiPage[]
): WikiPage | undefined => {
  const normalizedTarget = candidateTitle.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!normalizedTarget) return undefined;

  // 1. Exact title match
  const exactMatch = candidatePages.find(
    (p) => p.title.trim().toLowerCase().replace(/\s+/g, ' ') === normalizedTarget
  );
  if (exactMatch) return exactMatch;

  // 2. Single-name <-> multi-word name match (e.g., "John" <-> "John Arbuckle")
  const targetTokens = normalizedTarget.split(' ').filter(Boolean);
  const candidateCatSet = new Set(candidateCategories);

  const partialMatches = candidatePages.filter((page) => {
    const existingNorm = page.title.trim().toLowerCase().replace(/\s+/g, ' ');
    const existingTokens = existingNorm.split(' ').filter(Boolean);

    // Only apply single-name matching when one side is a single token and the other has 2+ tokens
    const isOneSingleWord =
      (targetTokens.length === 1 && existingTokens.length >= 2) ||
      (existingTokens.length === 1 && targetTokens.length >= 2);
    if (!isOneSingleWord) return false;

    const tokenOverlap =
      targetTokens.length === 1
        ? existingTokens[0] === targetTokens[0] || existingTokens.includes(targetTokens[0])
        : targetTokens[0] === existingTokens[0] || targetTokens.includes(existingTokens[0]);
    if (!tokenOverlap) return false;

    const existingCats =
      Array.isArray(page.categories) && page.categories.length > 0
        ? page.categories
        : [page.category];

    const sharesCategory = existingCats.some((c) => candidateCatSet.has(c));
    const characterCats = new Set<string>(['NPCs', 'Characters']);
    const bothCharacterLike =
      existingCats.some((c) => characterCats.has(c)) &&
      candidateCategories.some((c) => characterCats.has(c));

    return sharesCategory || bothCharacterLike;
  });

  // Avoid guessing if multiple distinct full names share the same first name
  if (partialMatches.length === 1) {
    return partialMatches[0];
  }

  return undefined;
};

const handleCommitLoreToWiki = async (rawLoreText: string) => {
  const trimmedKey = settings.apiKey.trim();
  const trimmedModel = settings.model.trim() || 'gemini-3.5-flash';
  const cleanedNotes = rawLoreText.trim();

  const currentCampaign =
  campaigns.find((c) => c.id === activeCampaignId) ?? null;

if (!currentCampaign || currentCampaign.id === undefined) {
  setStatusBanner('Select or create a campaign first before committing lore.');
  return;
}

const allowedCategoriesPrompt = [
    ...CATEGORIES.map((c) => `"${c}"`),
    ...customCategories.map((c) => `"${c.name}"`),
  ].join(', ');

  const customCategoryHintsPrompt = customCategories
    .map((c) =>
      c.hint
        ? `  * Use "${c.name}" for ${c.hint}.`
        : `  * Use "${c.name}" when it fits this campaign category.`
    )
    .join('\n');

    

const campaignId: number = currentCampaign.id;

  if (!trimmedKey) {
    setStatusBanner('Add your Gemini API key in Options first.');
    return;
  }
  if (!cleanedNotes) {
    setStatusBanner('Paste rough lore or session notes before committing to the wiki.');
    return;
  }

  setIsCommittingLore(true);
  setStatusBanner('Extracting entities, categories, and crosslinks...');

  const prompt = `You are a strict D&D campaign archivist. Extract ONLY the distinct entities or topics explicitly mentioned in the lore notes below. if the notes mention a potential quest, rescue, rumor, or lead (like people captured by bandits or a rumored cache), you can create a concise entry for that hook/lead (e.g., "Captured Villagers" or "Bandit Captives") and categorize it as "Quest Hook" or "Point of Interest" so your normalizer routes it straight into Points of Interest
.

CRITICAL ACCURACY RULES:
- Stick strictly to facts stated in the notes. Do NOT invent lore, backstories, hazards, magic systems, or extra descriptions that were not written.
- Do NOT create separate pages for things not actually mentioned in the notes.
- If a detail is minimal or only a rumor in the notes, keep the entry concise and accurate to that rather than making things up.

For EACH page:
- "title": Use the clear canonical name from the notes (e.g., "Shadowspire", "Tatiana", "Buried Treasure").
- "categories": Array of 1 to 3 best-fitting categories from: ${allowedCategoriesPrompt}. Include every category that clearly applies.
  * Use "Locations" for settlements, regions, or established places.
  * Use "Points of Interest" for specific sites, landmarks, caches, ruins, or rumored spots (such as buried treasure in the woods).
  * Use "NPCs" for non-player characters and "Characters" for player characters.
  * Use "Overworld/Lore" only for broader world history, rules, or setting-wide lore mentioned in the notes.
${customCategoryHintsPrompt ? `${customCategoryHintsPrompt}\n` : ''}
- "summary": 1 concise sentence strictly summarizing what the notes say about it.
- "body": Short, clean Markdown containing only facts from the notes (use [[Page Title]] for crosslinks to other extracted pages).
- "tags": 1-3 short lowercase tags without "#" symbols.

Return ONLY a JSON array of objects with keys: title, category, summary, body, tags.

Lore notes:
"""
${cleanedNotes}
"""`;

const hintLines = Object.entries(entryHints)
      .map(([, hint]) => (hint ? `  * Hint: ${hint}.` : ''))
      .filter(Boolean)
      .join('\n');

    const promptWithHints = hintLines
      ? prompt.replace(
          '\n\nLore notes:\n',
          `\n\nEntry hints for recognizing or linking existing scrolls:\n${hintLines}\n\nLore notes:\n`
        )
      : prompt;

  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(trimmedModel)}:generateContent?key=${encodeURIComponent(trimmedKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: promptWithHints }] }],
          generationConfig: {
            responseMimeType: 'application/json',
          },
        }),
      }
    );

    if (!response.ok) {
      const errData = await response.json().catch(() => null);
      throw new Error(errData?.error?.message || `HTTP ${response.status}`);
    }

    const data = await response.json();
    const jsonText =
      data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '[]';
    const parsed = JSON.parse(jsonText);
    const extracted: ExtractedWikiPage[] = Array.isArray(parsed) ? parsed : [];

    if (extracted.length === 0) {
      setStatusBanner('No distinct wiki pages were found in those notes.');
      return;
    }

    const existingPages = await db.pages
      .where('campaignId')
      .equals(campaignId)
      .toArray();    

const committedTitles: string[] = [];
    const createdPages: WikiPage[] = [];

    for (const item of extracted) {
      const title = (item.title || '').trim();
      if (!title) continue;

      const nextBody = (item.body || item.summary || '').trim();
      const nextSummary = (item.summary || '').trim();
      const nextTags = Array.from(
        new Set(
          Array.isArray(item.tags)
            ? item.tags.map((t) => String(t).trim()).filter(Boolean)
            : []
        )
      );
      const nextLinks = extractWikiLinks(`${nextSummary}\n${nextBody}`);
      const resolvedCats = resolveExtractedCategories(item, customCategories);

      const existing = findMatchingExistingPage(
        title,
        resolvedCats,
        existingPages
      );

      if (existing?.id) {
        const existingTitleTrimmed = existing.title.trim();
        const incomingWords = title.split(/\s+/).length;
        const existingWords = existingTitleTrimmed.split(/\s+/).length;

        const canonicalTitle =
          incomingWords > existingWords ? title : existingTitleTrimmed;
        const secondaryNameTag =
          canonicalTitle.toLowerCase() === title.toLowerCase()
            ? existingTitleTrimmed.toLowerCase()
            : title.toLowerCase();

        const mergedTags = Array.from(
          new Set([
            ...(existing.tags || []),
            ...nextTags,
            ...(secondaryNameTag !== canonicalTitle.toLowerCase()
              ? [secondaryNameTag]
              : []),
          ])
        );
        const existingCats = resolveExtractedCategories(
          {
            category: existing.category,
            categories: existing.categories,
          },
          customCategories
        );
        const mergedCategories = Array.from(
          new Set([...existingCats, ...resolvedCats])
        );
        const primaryCategory = mergedCategories[0] || existing.category;
        const mergedBody =
          existing.body && nextBody
            ? `${existing.body}\n\n---\n\n${nextBody}`
            : existing.body || nextBody;
        const mergedSummary = existing.summary || nextSummary;

        await db.pages.update(existing.id, {
          title: canonicalTitle,
          category: primaryCategory,
          categories: mergedCategories,
          summary: mergedSummary,
          body: mergedBody,
          tags: mergedTags,
          links: extractWikiLinks(`${mergedSummary}\n${mergedBody}`),
          updatedAt: Date.now(),
        });

        // Keep existingPages in sync if another item in the same batch mentions the same person
        existing.title = canonicalTitle;
        existing.category = primaryCategory;
        existing.categories = mergedCategories;
        existing.summary = mergedSummary;
        existing.body = mergedBody;
        existing.tags = mergedTags;

        committedTitles.push(canonicalTitle);
      } else {
        const now = Date.now();
        const primaryCategory = resolvedCats[0];
        const newId = await db.pages.add({
          campaignId,
          title,
          category: primaryCategory,
          categories: resolvedCats,
          summary: nextSummary,
          body: nextBody,
          tags: nextTags,
          links: nextLinks,
          createdAt: now,
          updatedAt: now,
        });

        const newPage: WikiPage = {
          id: newId,
          campaignId,
          title,
          category: primaryCategory,
          categories: resolvedCats,
          summary: nextSummary,
          body: nextBody,
          tags: nextTags,
          links: nextLinks,
          createdAt: now,
          updatedAt: now,
        };

        existingPages.push(newPage);
        createdPages.push(newPage);
        committedTitles.push(title);
      }
    }

    if (committedTitles.length === 0) {
      setStatusBanner('No valid wiki pages could be extracted.');
      return;
    }

    await loadCampaignData(campaignId);

    if (createdPages.length > 0) {
      setIsIndexing(true);
      try {
        for (const page of createdPages) {
          await indexWikiPage(page);
        }
        setChunkCount(
          await db.chunks.where('campaignId').equals(campaignId).count()
        );
      } finally {
        setIsIndexing(false);
      }
    }
    
    setStatusBanner(
      `Committed ${committedTitles.length} page(s): ${committedTitles.join(', ')}.`
    );
  } catch (err: any) {
    setStatusBanner(
      `Commit failed: ${err?.message || 'Could not parse lore output.'}`
    );
  } finally {
    setIsCommittingLore(false);
  }
};
  const handleTestConnection = async () => {
  const trimmedKey = settings.apiKey.trim();
  const trimmedModel = settings.model.trim() || 'gemini-2.5-flash';

  if (!trimmedKey) {
    setKeyTestResult({
      ok: false,
      message: 'Paste an API key first, then test the connection.',
    });
    return;
  }

  setIsTestingKey(true);
  setKeyTestResult(null);

  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(trimmedModel)}:generateContent?key=${encodeURIComponent(trimmedKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: 'Reply with OK' }] }],
        }),
      }
    );

    if (!response.ok) {
      const errData = await response.json().catch(() => null);
      const apiMessage =
        errData?.error?.message || `HTTP ${response.status} from Gemini API`;
      setKeyTestResult({ ok: false, message: apiMessage });
    } else {
      setKeyTestResult({
        ok: true,
        message: `Connected to ${trimmedModel}. Ready to save.`,
      });
    }
  } catch {
    setKeyTestResult({
      ok: false,
      message: 'Network error reaching Google AI Studio API.',
    });
  } finally {
    setIsTestingKey(false);
  }
};


    const customStorageKey = (campaignId: number) =>
    `dungeon-scroll-custom-cats-${campaignId}`;

const [aiHint, setAiHint] = useState('');
  const [entryHints, setEntryHints] = useState<Record<string, string>>({});

  const entryHintsStorageKey = (campaignId: number) =>
    `dungeon-scroll-entry-hints-${campaignId}`;

  function loadEntryHints(campaignId: number): Record<string, string> {
    try {
      const raw = localStorage.getItem(entryHintsStorageKey(campaignId));
      const parsed = raw ? JSON.parse(raw) : {};
      const clean =
        parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? (parsed as Record<string, string>)
          : {};
      setEntryHints(clean);
      return clean;
    } catch {
      setEntryHints({});
      return {};
    }
  }

  function persistEntryHints(
    campaignId: number,
    nextHints: Record<string, string>
  ) {
    setEntryHints(nextHints);
    localStorage.setItem(
      entryHintsStorageKey(campaignId),
      JSON.stringify(nextHints)
    );
  }


function handleStartEditCategory(catName: string) {
  const foundCustom = customCategories.find((c) => c.name === catName);
  setIsAddingCategory(false);
  setEditingCategoryName(catName);
  setEditCategoryName(foundCustom ? foundCustom.name : catName);
  setEditCategoryHint(foundCustom?.hint ?? '');
}

async function handleSaveEditedCategory(e: React.FormEvent) {
  e.preventDefault();
  if (!activeCampaignId || !editingCategoryName) return;

  const oldName = editingCategoryName;
  const nextName = editCategoryName.trim();
  const nextHint = editCategoryHint.trim();
  if (!nextName) return;

  const nameConflict = allCategories.some(
    (c) =>
      c.toLowerCase() === nextName.toLowerCase() &&
      c.toLowerCase() !== oldName.toLowerCase()
  );
  if (nameConflict) {
    setStatusBanner(`Category "${nextName}" already exists.`);
    return;
  }

  const baseList =
    customCategories.length > 0
      ? customCategories
      : allCategories.map((name) => ({ name }));

  const hasEntry = baseList.some((c) => c.name === oldName);
  const updatedList = hasEntry
    ? baseList.map((c) =>
        c.name === oldName
          ? {
              name: nextName,
              ...(nextHint ? { hint: nextHint } : {}),
            }
          : c
      )
    : [
        ...baseList,
        {
          name: nextName,
          ...(nextHint ? { hint: nextHint } : {}),
        },
      ];

  setCustomCategories(updatedList);
  localStorage.setItem(
    customStorageKey(activeCampaignId),
    JSON.stringify(updatedList)
  );

  if (nextName !== oldName) {
    await db.pages
  .where({ campaignId: activeCampaignId, category: oldName })
  .modify({ category: nextName as WikiCategory });
  }

  setEditingCategoryName(null);
  setStatusBanner(
    nextName !== oldName
      ? `Renamed category "${oldName}" to "${nextName}".`
      : `Updated category "${nextName}".`
  );
}

async function handleDeleteCategory(catName: string) {
  if (!activeCampaignId) return;
  const isBuiltIn = (CATEGORIES as string[]).includes(catName);
  if (isBuiltIn) {
    setStatusBanner(`Built-in category "${catName}" cannot be deleted.`);
    return;
  }

  const affectedPages = pages.filter((p) => p.category === catName);
  const confirmMsg =
    affectedPages.length > 0
      ? `Delete custom category "${catName}"? ${affectedPages.length} scroll(s) will be moved to "Overworld/Lore".`
      : `Delete custom category "${catName}"?`;

  if (!window.confirm(confirmMsg)) return;

  for (const page of affectedPages) {
    if (page.id) {
      await db.pages.update(page.id, {
        category: 'Overworld/Lore',
        updatedAt: Date.now(),
      });
    }
  }

  const updatedCustom = customCategories.filter((c) => c.name !== catName);
  setCustomCategories(updatedCustom);
  localStorage.setItem(customStorageKey(activeCampaignId), JSON.stringify(updatedCustom));
  if (editingCategoryName === catName) {
    setEditingCategoryName(null);
  }
  await loadCampaignData(activeCampaignId);
  setStatusBanner(`Deleted category "${catName}".`);
}
  

  function loadCustomCategories(campaignId: number) {
  try {
    const raw = localStorage.getItem(customStorageKey(campaignId));
    if (raw === null) {
      setCustomCategories(CATEGORIES.map((name) => ({ name })));
      return;
    }
    const parsed = JSON.parse(raw);
    setCustomCategories(Array.isArray(parsed) ? parsed : []);
  } catch {
    setCustomCategories(CATEGORIES.map((name) => ({ name })));
  }
}

  function handleAddCustomCategory(e: React.FormEvent) {
    e.preventDefault();
    if (!activeCampaignId) return;
    const cleanName = newCategoryName.trim();
    const cleanHint = newCategoryHint.trim();
    if (!cleanName) return;

    const existsAlready = customCategories.some(
  (c) => c.name.toLowerCase() === cleanName.toLowerCase()
);

if (existsAlready) {
  setStatusBanner(`Category "${cleanName}" already exists.`);
  return;
}

    const updated = [
      ...customCategories,
      { name: cleanName, ...(cleanHint ? { hint: cleanHint } : {}) },
    ];
    setCustomCategories(updated);
    localStorage.setItem(customStorageKey(activeCampaignId), JSON.stringify(updated));
    setExpandedCategories((prev) => ({ ...prev, [cleanName]: true }));
    setNewCategoryName('');
    setNewCategoryHint('');
    setIsAddingCategory(false);
    setStatusBanner(`Added custom category "${cleanName}".`);
  }

  const allCategories: string[] = customCategories.map((c) => c.name);


  const activeCampaign =
    campaigns.find((c) => c.id === activeCampaignId) ?? null;

  async function loadCampaigns() {
    const list = await db.campaigns.orderBy('updatedAt').reverse().toArray();
    setCampaigns(list);
    return list;
  }

  async function loadCampaignData(campaignId: number) {
    const campaignPages = await db.pages
      .where('campaignId')
      .equals(campaignId)
      .toArray();
    campaignPages.sort((a, b) => a.title.localeCompare(b.title));

    const totalChunks = await db.chunks
      .where('campaignId')
      .equals(campaignId)
      .count();

    setPages(campaignPages);
    setChunkCount(totalChunks);
    return campaignPages;
  }

  useEffect(() => {
    onIndexStatus((msg: string) => setIndexStatus(msg));
    ensureDefaultSettings().then((s) => setSettings(s));
    loadCampaigns();
  }, []);

  async function handleSelectCampaign(campaign: CampaignProfile) {
    if (!campaign.id) return;
    setActiveCampaignId(campaign.id);
    setSelectedPageId(null);
    setPageHistory([]);
    setIsEditing(false);
    setQuickQuery('');
    setQuickSnapshot('');
    setQuickMatches([]);
    setActiveView('scribe');
    loadCustomCategories(campaign.id);
    loadCustomCategories(campaign.id);
    loadEntryHints(campaign.id);
    await loadCampaignData(campaign.id);
    setScreen('workspace');
  }

  async function handleCreateCampaign(e: React.FormEvent) {
    e.preventDefault();
    const cleanName = newCampaignName.trim();
    if (!cleanName) return;

    const now = Date.now();
    const id = await db.campaigns.add({
      name: cleanName,
      createdAt: now,
      updatedAt: now,
    });

    setNewCampaignName('');
    setIsCreatingCampaign(false);
    const list = await loadCampaigns();
    const created = list.find((c) => c.id === id);
    if (created) {
      await handleSelectCampaign(created);
    }
  }

  async function handleDeleteCampaign(campaign: CampaignProfile) {
    if (!campaign.id) return;
    if (
      !window.confirm(
        `Delete campaign "${campaign.name}" and all of its wiki pages? This cannot be undone.`
      )
    ) {
      return;
    }

    await db.chunks.where('campaignId').equals(campaign.id).delete();
    await db.pages.where('campaignId').equals(campaign.id).delete();
    await db.campaigns.delete(campaign.id);
    localStorage.removeItem(customStorageKey(campaign.id));

    if (activeCampaignId === campaign.id) {
      setActiveCampaignId(null);
      setPages([]);
      setChunkCount(0);
      setSelectedPageId(null);
      setPageHistory([]);
    }

    await loadCampaigns();
  }

  const selectedPage = pages.find((p) => p.id === selectedPageId) ?? null;

  function toggleCategory(cat: WikiCategory) {
    setExpandedCategories((prev) => ({ ...prev, [cat]: !prev[cat] }));
  }

  function startNewPage(
    prefillTitle = '',
    prefillCategory: WikiCategory = 'NPCs'
  ) {
    setSelectedPageId(null);
    setTitle(prefillTitle);
    setCategory(prefillCategory);
    setSummary('');
    setBody('');
    setTagsInput('');
    setAiHint('');
    setUnlinkedMentions([]);
    setIsEditing(true);
    setActiveView('scribe');
  }

  function startEditPage(page: WikiPage) {
    setSelectedPageId(page.id ?? null);
    setTitle(page.title);
    setCategory(normalizeCategory(page.category));
    setSummary(page.summary);
    setBody(page.body);
    setTagsInput(page.tags.join(', '));
    const lookupKey = page.id ? String(page.id) : page.title;
    setAiHint(entryHints[lookupKey] ?? '');
    setUnlinkedMentions([]);
    setIsEditing(true);
    setActiveView('scribe');
  }

  async function handleSavePage(e: React.FormEvent) {
    e.preventDefault();
    if (!activeCampaignId) return;
    const cleanTitle = title.trim();
    if (!cleanTitle) return;

    const now = Date.now();
    const tags = tagsInput
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    const links = extractWikiLinks(`${summary}\n${body}`);

    let savedPage: WikiPage;

    if (selectedPage?.id) {
      const updates = {
        title: cleanTitle,
        category,
        summary: summary.trim(),
        body: body.trim(),
        tags,
        links,
        updatedAt: now,
      };
      await db.pages.update(selectedPage.id, updates);
      savedPage = { ...selectedPage, ...updates };
    } else {
      const newId = await db.pages.add({
        campaignId: activeCampaignId,
        title: cleanTitle,
        category,
        summary: summary.trim(),
        body: body.trim(),
        tags,
        links,
        createdAt: now,
        updatedAt: now,
      });
      savedPage = {
        id: newId,
        campaignId: activeCampaignId,
        title: cleanTitle,
        category,
        summary: summary.trim(),
        body: body.trim(),
        tags,
        links,
        createdAt: now,
        updatedAt: now,
      };
      setSelectedPageId(newId);
    }

    const cleanHint = aiHint.trim();
    const nextHints = { ...entryHints };
    if (savedPage.id) {
      delete nextHints[savedPage.title];
      if (cleanHint) {
        nextHints[String(savedPage.id)] = cleanHint;
      } else {
        delete nextHints[String(savedPage.id)];
      }
      persistEntryHints(activeCampaignId, nextHints);
    }

    await db.campaigns.update(activeCampaignId, { updatedAt: now });
    await loadCampaigns();
    setExpandedCategories((prev) => ({ ...prev, [category]: true }));
    await loadCampaignData(activeCampaignId);
    setIsEditing(false);

    setIsIndexing(true);
    indexWikiPage(savedPage)
      .then(async () => {
        setChunkCount(
          await db.chunks.where('campaignId').equals(activeCampaignId).count()
        );
        setIndexStatus(`Indexed "${savedPage.title}".`);
      })
      .catch((err) =>
        setIndexStatus(
          `Index warning: ${err instanceof Error ? err.message : String(err)}`
        )
      )
      .finally(() => setIsIndexing(false));
  }

  async function handleDeletePage(page: WikiPage) {
    if (!page.id || !activeCampaignId) return;
    if (!window.confirm(`Delete "${page.title}" from the Wiki?`)) return;
    await db.pages.delete(page.id);
    await db.chunks.where('pageId').equals(page.id).delete();
    await loadCampaignData(activeCampaignId);
    setSelectedPageId(null);
    setIsEditing(false);
  }

  function openPageByTitle(targetTitle: string) {
    const found = pages.find(
      (p) => p.title.toLowerCase() === targetTitle.toLowerCase()
    );
    if (found?.id) {
      openWikiPage(found.id);
      setExpandedCategories((prev) => ({ ...prev, [found.category]: true }));
      setIsEditing(false);
      setActiveView('scribe');
    } else {
      startNewPage(targetTitle);
    }
  }

  function renderLinkedText(text: string) {
    const parts = text.split(/(\[\[[^\]]+\]\])/g);
    return parts.map((part, idx) => {
      const match = part.match(/^\[\[([^\]]+)\]\]$/);
      if (!match) return <span key={idx}>{part}</span>;
    const [rawTarget, display] = match[1].split('|').map((s) => s.trim());

    if (
      selectedPage &&
      rawTarget.toLowerCase() === selectedPage.title.toLowerCase()
    ) {
      return <span key={idx}>{display || rawTarget}</span>;
    }

    const exists = pages.some(
      (p) => p.title.toLowerCase() === rawTarget.toLowerCase()
    );
      return (
        <button
          key={idx}
          type="button"
          onClick={() => openPageByTitle(rawTarget)}
          style={{
            background: 'none',
            border: 'none',
            padding: 0,
            font: 'inherit',
            cursor: 'pointer',
            textDecoration: 'underline',
            color: exists ? THEME.link : THEME.linkMissing,
          }}
          title={exists ? `Open ${rawTarget}` : `Create entry: ${rawTarget}`}
        >
          {display || rawTarget}
        </button>
      );
    });
  }

  async function handleQuickScribeSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!activeCampaignId) return;
    const q = quickQuery.trim();
    if (!q) return;

    const lower = q.toLowerCase();
    if (lower.startsWith('add:') || lower.startsWith('new:')) {
      const newTitle = q.slice(q.indexOf(':') + 1).trim();
      setQuickQuery('');
      startNewPage(newTitle);
      return;
    }
    if (lower.startsWith('edit:')) {
      const target = q.slice(q.indexOf(':') + 1).trim().toLowerCase();
      const match = pages.find((p) => p.title.toLowerCase().includes(target));
      if (match) {
        setQuickQuery('');
        startEditPage(match);
        return;
      }
    }

    setIsQuickSearching(true);
    setQuickSnapshot('');
    setQuickMatches([]);

    try {
      let results = await searchWikiContext(activeCampaignId, q, 4);

      if (results.length === 0 && pages.length > 0 && chunkCount === 0) {
        await reindexCampaignPages(activeCampaignId);
        setChunkCount(
          await db.chunks.where('campaignId').equals(activeCampaignId).count()
        );
        results = await searchWikiContext(activeCampaignId, q, 4);
      }

      if (results.length === 0) {
        const directHits = pages
          .filter(
            (p) =>
              p.title.toLowerCase().includes(lower) ||
              p.summary.toLowerCase().includes(lower) ||
              p.body.toLowerCase().includes(lower) ||
              p.tags.some((t) => t.toLowerCase().includes(lower))
          )
          .slice(0, 4);

        results = directHits.map((p) => ({
          pageId: p.id!,
          pageTitle: p.title,
          category: p.category,
          summary: p.summary,
          excerpt: p.body.slice(0, 180),
          score: 1.0,
        }));
      }

      setQuickMatches(results);

      if (results.length === 0) {
        setQuickSnapshot(
          `No matching scrolls found for "${q}". You can create a new entry for it right below.`
        );
      } else {
        const top = results[0];
        const summaryLine = top.summary || top.excerpt;
        setQuickSnapshot(
          `Top match — ${top.pageTitle} (${top.category}): ${summaryLine}`
        );
      }
    } catch (err) {
      setQuickSnapshot(
        `Local search error: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setIsQuickSearching(false);
    }
  }

  async function handleScholarSend(e: React.FormEvent) {
    e.preventDefault();
    if (!activeCampaignId) return;
    const text = chatInput.trim();
    if (!text || isChatting) return;

    const userMsg: ChatMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content: text,
    };

    const nextHistory = [...chatHistory, userMsg];
    setChatHistory(nextHistory);
    setChatInput('');
    setIsChatting(true);

    try {
      const contexts = await searchWikiContext(activeCampaignId, text, 4);
      const { reply, suggestAddToWiki } = await sendScholarChat(
        activeCampaignId,
        nextHistory,
        text,
        contexts
      );

      setChatHistory((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          role: 'assistant',
          content: reply,
          sources: contexts,
          suggestAddToWiki,
          wikiDraftSeed: `${text}\n\n${reply}`,
        },
      ]);
    } catch (err) {
      setChatHistory((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          role: 'assistant',
          content: `Error: ${
            err instanceof Error ? err.message : 'Could not reach Scholar API.'
          }`,
        },
      ]);
    } finally {
      setIsChatting(false);
    }
  }

  async function handleReindexAll() {
    if (!activeCampaignId) return;
    setIsIndexing(true);
    try {
      const count = await reindexCampaignPages(activeCampaignId);
      setChunkCount(
        await db.chunks.where('campaignId').equals(activeCampaignId).count()
      );
      setIndexStatus(`Re-indexed ${count} page(s).`);
    } catch (err) {
      setIndexStatus(
        `Index error: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setIsIndexing(false);
    }
  }

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    await db.settings.put({
      ...settings,
      id: 'default',
      apiKey: settings.apiKey.trim(),
      model:
        settings.model.trim() || PROVIDER_PRESETS[settings.provider].defaultModel,
    });
    setStatusBanner('Options saved locally.');
    setTimeout(() => setStatusBanner(''), 2500);
  }

  function handleProviderChange(nextProvider: CloudProvider) {
    setSettings((prev) => ({
      ...prev,
      provider: nextProvider,
      model: PROVIDER_PRESETS[nextProvider].defaultModel,
    }));
  }

  async function handleExportJson() {
    if (!activeCampaignId || !activeCampaign) return;
    const campaignPages = await db.pages
      .where('campaignId')
      .equals(activeCampaignId)
      .toArray();
    const blob = new Blob(
      [
        JSON.stringify(
          {
            app: 'Dungeon Scrolls',
            campaign: activeCampaign.name,
            exportedAt: new Date().toISOString(),
            pages: campaignPages,
          },
          null,
          2
        ),
      ],
      { type: 'application/json' }
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeCampaign.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')}-backup.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleExportMarkdown() {
    if (!activeCampaignId || !activeCampaign) return;
    const campaignPages = await db.pages
      .where('campaignId')
      .equals(activeCampaignId)
      .toArray();
    const md = campaignPages
      .map(
        (p) =>
          `# ${p.title} (${p.category})\n\n> ${p.summary}\n\n${p.body}\n\nTags: ${p.tags.join(', ')}\n\n---`
      )
      .join('\n\n');
    const blob = new Blob([md], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeCampaign.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')}.md`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleImportJson(e: React.ChangeEvent<HTMLInputElement>) {
    if (!activeCampaignId) return;
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const importedPages: WikiPage[] = Array.isArray(parsed.pages)
        ? parsed.pages
        : Array.isArray(parsed)
          ? parsed
          : [];
      for (const p of importedPages) {
        await db.pages.add({
          campaignId: activeCampaignId,
          title: String(p.title || 'Untitled'),
          category: normalizeCategory(p.category),
          summary: String(p.summary || ''),
          body: String(p.body || ''),
          tags: Array.isArray(p.tags) ? p.tags.map(String) : [],
          links: extractWikiLinks(`${p.summary || ''}\n${p.body || ''}`),
          createdAt: Number(p.createdAt) || Date.now(),
          updatedAt: Number(p.updatedAt) || Date.now(),
        });
      }
      await loadCampaignData(activeCampaignId);
      await handleReindexAll();
      setStatusBanner(`Imported ${importedPages.length} scroll(s).`);
    } catch {
      setStatusBanner('Could not read JSON backup file.');
    } finally {
      e.target.value = '';
    }
  }

  const backlinks = selectedPage
    ? pages.filter(
        (p) =>
          p.id !== selectedPage.id &&
          p.links.some(
            (l) => l.toLowerCase() === selectedPage.title.toLowerCase()
          )
      )
    : [];

  const shellStyle: React.CSSProperties = {
    minHeight: '100vh',
    backgroundImage: `${THEME.bgOverlay}, url("${import.meta.env.BASE_URL}background.jpg")`,
    backgroundSize: 'cover',
    backgroundPosition: 'center',
    backgroundAttachment: 'fixed',
    color: THEME.text,
    fontFamily: 'system-ui, -apple-system, sans-serif',
    fontSize: fontScale === 'large' ? '17px' : '15px',
  };

  const inputStyle: React.CSSProperties = {
    padding: '0.55rem 0.75rem',
    borderRadius: '7px',
    border: `1px solid ${THEME.border}`,
    backgroundColor: THEME.surfaceInset,
    color: THEME.text,
  };

  /* ================= HOME SCREEN ================= */
  if (screen === 'home') {
    return (
      <div
        style={{
          ...shellStyle,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '2rem 1.25rem',
        }}
      >
        <div
          style={{
            width: '100%',
            maxWidth: '460px',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: '1.5rem',
            textAlign: 'center',
          }}
        >
          <img
            src={`${import.meta.env.BASE_URL}Master-logo.png`}
            alt="Dungeon Scroll Master Emblem"
            style={{
              width: '100%',
              maxWidth: '340px',
              height: 'auto',
              objectFit: 'contain',
              filter: 'drop-shadow(0 12px 24px rgba(0, 0, 0, 0.75))',
            }}
          />

          {isCreatingCampaign ? (
            <form
              onSubmit={handleCreateCampaign}
              style={{
                width: '100%',
                backgroundColor: THEME.surface,
                border: `1px solid ${THEME.border}`,
                borderRadius: '12px',
                padding: '1rem',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.75rem',
                backdropFilter: 'blur(4px)',
              }}
            >
              <input
                autoFocus
                required
                type="text"
                placeholder="Name your campaign..."
                value={newCampaignName}
                onChange={(e) => setNewCampaignName(e.target.value)}
                style={{
                  ...inputStyle,
                  fontSize: '1rem',
                }}
              />
              <div style={{ display: 'flex', gap: '0.6rem', justifyContent: 'center' }}>
                <button
                  type="submit"
                  style={{
                    backgroundColor: THEME.saveBtn,
                    color: '#fff',
                    border: 'none',
                    borderRadius: '8px',
                    padding: '0.6rem 1.25rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Create & Enter
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsCreatingCampaign(false);
                    setNewCampaignName('');
                  }}
                  style={{
                    backgroundColor: THEME.surfaceElevated,
                    color: THEME.text,
                    border: `1px solid ${THEME.border}`,
                    borderRadius: '8px',
                    padding: '0.6rem 1rem',
                    cursor: 'pointer',
                  }}
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <button
              type="button"
              onClick={() => setIsCreatingCampaign(true)}
              style={{
                backgroundColor: THEME.primaryBtn,
                color: '#fffbeb',
                border: `1px solid ${THEME.accent}`,
                borderRadius: '10px',
                padding: '0.75rem 1.75rem',
                fontSize: '1.05rem',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              New Campaign
            </button>
          )}

          {campaigns.length > 0 && (
            <div
              style={{
                width: '100%',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.6rem',
                textAlign: 'left',
              }}
            >
              <div
                style={{
                  fontSize: '0.82rem',
                  textTransform: 'uppercase',
                  letterSpacing: '0.06em',
                  color: THEME.textMuted,
                  textAlign: 'center',
                }}
              >
                Saved Campaigns
              </div>

              {campaigns.map((camp) => (
                <div
                  key={camp.id}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'stretch',
                    gap: '0.5rem',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => handleSelectCampaign(camp)}
                    style={{
                      flex: 1,
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      backgroundColor: THEME.surface,
                      border: `1px solid ${THEME.border}`,
                      borderRadius: '10px',
                      padding: '0.85rem 1rem',
                      color: THEME.text,
                      cursor: 'pointer',
                      backdropFilter: 'blur(4px)',
                    }}
                  >
                    <strong
                      style={{
                        fontFamily: 'Georgia, "Times New Roman", serif',
                        fontSize: '1.05rem',
                      }}
                    >
                      {camp.name}
                    </strong>
                    <span style={{ fontSize: '0.85rem', color: THEME.link }}>
                      Open →
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleDeleteCampaign(camp)}
                    title={`Delete ${camp.name}`}
                    style={{
                      backgroundColor: THEME.dangerBtn,
                      color: THEME.dangerText,
                      border: `1px solid ${THEME.borderSubtle}`,
                      borderRadius: '10px',
                      padding: '0 0.9rem',
                      fontSize: '0.85rem',
                      fontWeight: 600,
                      cursor: 'pointer',
                      flexShrink: 0,
                    }}
                  >
                    Delete
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  /* ================= MAIN WORKSPACE SCREEN ================= */
  return (
    <div
      style={{
        ...shellStyle,
        display: 'flex',
        flexDirection: 'column',
      }}
      
    >
      <style>{`
          @media (max-width: 700px) {
            .ds-workspace {
              flex-direction: column !important;
              flex-wrap: nowrap !important;
            }
            .ds-sidebar {
              width: 100% !important;
              min-width: 0 !important;
              max-width: none !important;
              border-right: none !important;
              border-bottom: 1px solid #5c4732 !important;
              box-sizing: border-box;
            }
            .ds-main {
              width: 100% !important;
              min-width: 0 !important;
              max-width: none !important;
              padding: 1rem 0.85rem !important;
              box-sizing: border-box;
            }
          }
        `}</style>
        
<header
        
        style={{
          padding: '0.8rem 1rem',
          backgroundColor: THEME.surface,
          borderBottom: `1px solid ${THEME.border}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '0.75rem',
        }}
      >
        <button
          type="button"
          onClick={() => setScreen('home')}
          title="Return to Home / Campaigns"
          style={{
            background: 'none',
            border: 'none',
            padding: 0,
            display: 'flex',
            alignItems: 'center',
            gap: '0.6rem',
            cursor: 'pointer',
            minWidth: 0,
            flex: '1 1 auto',
          }}
        >
          <img
            src={`${import.meta.env.BASE_URL}DS-logo.png`}
            alt="Dungeon Scrolls Emblem"
            style={{
              height: '52px',
              width: 'auto',
              objectFit: 'contain',
              flexShrink: 0,
            }}
          />
          <img
            src={`${import.meta.env.BASE_URL}DS-long-logo.png`}
            alt="Dungeon Scrolls"
            style={{
              height: '46px',
              width: 'auto',
              maxWidth: 'min(260px, 42vw)',
              objectFit: 'contain',
              minWidth: 0,
            }}
          />
        </button>

        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-end',
            justifyContent: 'center',
            gap: '0.15rem',
            textAlign: 'right',
            flexShrink: 0,
            maxWidth: '38%',
          }}
        >
          <span
            style={{
              fontFamily: 'Georgia, "Times New Roman", serif',
              fontSize: '0.9rem',
              color: THEME.link,
              fontWeight: 700,
              lineHeight: 1.2,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              maxWidth: '100%',
            }}
          >
            {activeCampaign?.name}
          </span>
          <span
            style={{
              fontSize: '0.72rem',
              color: THEME.textMuted,
              lineHeight: 1.2,
              maxWidth: '100%',
            }}
          >
            {indexStatus}
          </span>
        </div>
      </header>

      <div
        className="ds-workspace"
        style={{
          display: 'flex',
          flex: 1,
          flexWrap: 'wrap',
        }}
      >
        <aside
          style={{
            width: '220px',
            minWidth: '190px',
            backgroundColor: THEME.surface,
            borderRight: `1px solid ${THEME.border}`,
            padding: '1rem 0.75rem',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.45rem',
          }}
        >
          {(
            [
              { id: 'scribe', label: 'Wiki Scribe' },
              { id: 'scholar', label: 'Scholar Chat' },
              { id: 'options', label: 'Options' },
            ] as { id: NavView; label: string }[]
          ).map((item) => {
            const active = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveView(item.id);
                  if (item.id === 'scribe') {
                    setIsEditing(false);
                  }
                }}
                style={{
                  textAlign: 'left',
                  padding: '0.65rem 0.85rem',
                  borderRadius: '8px',
                  border: active
                    ? `1px solid ${THEME.accent}`
                    : `1px solid ${THEME.borderSubtle}`,
                  backgroundColor: active
                    ? THEME.accentSoft
                    : THEME.surfaceInset,
                  color: active ? THEME.link : THEME.text,
                  fontWeight: active ? 700 : 500,
                  fontSize: '0.98rem',
                  cursor: 'pointer',
                }}
              >
                {item.label}
              </button>
            );
          })}

          <div
            style={{
              marginTop: 'auto',
              paddingTop: '1rem',
              borderTop: `1px solid ${THEME.borderSubtle}`,
              fontSize: '0.78rem',
              color: THEME.textDim,
            }}
          >
            {pages.length} Scroll{pages.length === 1 ? '' : 's'} in Campaign
          </div>
        </aside>

        <main
          style={{
            flex: 1,
            minWidth: '300px',
            padding: '1.25rem 1.5rem',
            maxWidth: '900px',
            margin: '0 auto',
          }}
        >
          {statusBanner && (
            <div
              style={{
                marginBottom: '1rem',
                padding: '0.6rem 0.9rem',
                borderRadius: '7px',
                backgroundColor: THEME.surfaceElevated,
                border: `1px solid ${THEME.accent}`,
                color: THEME.text,
                fontSize: '0.88rem',
              }}
            >
              {statusBanner}
            </div>
          )}

          {activeView === 'scribe' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
              <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => setIsAddingCategory((prev) => !prev)}
                  style={{
                    backgroundColor: THEME.surfaceInset,
                    color: THEME.link,
                    border: `1px solid ${THEME.border}`,
                    borderRadius: '6px',
                    padding: '0.35rem 0.7rem',
                    fontSize: '0.82rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  + Category
                </button>
                <button
                  type="button"
                  onClick={() => startNewPage()}
                  style={{
                    backgroundColor: THEME.primaryBtn,
                    color: '#fffbeb',
                    border: `1px solid ${THEME.accent}`,
                    borderRadius: '6px',
                    padding: '0.35rem 0.75rem',
                    fontSize: '0.82rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  + New Entry
                </button>
                
              </div>
              

                {isAddingCategory ? (
                  <div
                    style={{
                      marginBottom: '0.75rem',
                      padding: '0.7rem',
                      borderRadius: '8px',
                      backgroundColor: THEME.surfaceInset,
                      border: `1px solid ${THEME.borderSubtle}`,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '0.5rem',
                    }}
                  >
                    <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                      <input
                        type="text"
                        placeholder="Category name (e.g., Airships)"
                        value={newCategoryName}
                        onChange={(e) => setNewCategoryName(e.target.value)}
                        style={{ ...inputStyle, flex: '1 1 180px', minWidth: 0 }}
                      />
                      <input
                        type="text"
                        placeholder="Optional AI hint (e.g., Skyships and galleons)"
                        value={newCategoryHint}
                        onChange={(e) => setNewCategoryHint(e.target.value)}
                        style={{ ...inputStyle, flex: '2 1 220px', minWidth: 0 }}
                      />
                    </div>
                    <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end' }}>
                      <button
                        type="button"
                        onClick={() => setIsAddingCategory(false)}
                        style={{
                          backgroundColor: THEME.surfaceElevated,
                          color: THEME.textMuted,
                          border: `1px solid ${THEME.border}`,
                          borderRadius: '6px',
                          padding: '0.3rem 0.65rem',
                          fontSize: '0.8rem',
                          cursor: 'pointer',
                        }}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={handleAddCustomCategory}
                        style={{
                          backgroundColor: THEME.saveBtn,
                          color: '#fff',
                          border: 'none',
                          borderRadius: '6px',
                          padding: '0.3rem 0.75rem',
                          fontSize: '0.8rem',
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        Save Category
                      </button>
                    </div>
                  </div>
                ) : null}

                <form
                  onSubmit={handleQuickScribeSubmit}
                  style={{ display: 'flex', gap: '0.5rem', minWidth: 0 }}
                >
                  <input
                    type="text"
                    placeholder='Ask local index (e.g. "secret ledger") or type "add: Name" / "edit: Name"...'
                    value={quickQuery}
                    onChange={(e) => setQuickQuery(e.target.value)}
                    style={{
                      ...inputStyle,
                      flex: 1,
                      minWidth: 0,
                    }}
                  />
                  <button
                    type="submit"
                    disabled={isQuickSearching}
                    style={{
                      backgroundColor: THEME.tealBtn,
                      color: '#fff',
                      border: 'none',
                      borderRadius: '7px',
                      padding: '0.55rem 1rem',
                      fontWeight: 600,
                      cursor: 'pointer',
                      flexShrink: 0,
                    }}
                  >
                    {isQuickSearching ? '...' : 'Search'}
                  </button>
</form>

                {(quickSnapshot || quickMatches.length > 0) && (
                  <div
                    style={{
                      marginTop: '0.75rem',
                      padding: '0.75rem',
                      borderRadius: '7px',
                      backgroundColor: THEME.surfaceInset,
                      borderLeft: `3px solid ${THEME.accent}`,
                      fontSize: '0.9rem',
                    }}
                  >
                    {quickSnapshot && (
                      <p style={{ margin: '0 0 0.5rem', lineHeight: 1.5 }}>
                        {quickSnapshot}
                      </p>
                    )}

                    {quickMatches.length > 0 ? (
                      <div
                        style={{
                          display: 'flex',
                          gap: '0.45rem',
                          flexWrap: 'wrap',
                          alignItems: 'center',
                        }}
                      >
                        <span style={{ fontSize: '0.78rem', color: THEME.textMuted }}>
                          Relevant Scrolls:
                        </span>
                        {quickMatches.map((m) => (
                          <button
                            key={m.pageId}
                            type="button"
                            onClick={() => {
                              setSelectedPageId(m.pageId);
                              setIsEditing(false);
                            }}
                            style={{
                              backgroundColor: THEME.surfaceElevated,
                              color: THEME.link,
                              border: `1px solid ${THEME.border}`,
                              borderRadius: '6px',
                              padding: '0.22rem 0.6rem',
                              fontSize: '0.8rem',
                              cursor: 'pointer',
                            }}
                          >
                            {m.pageTitle}
                          </button>
                        ))}
                      </div>
                    ) : (
                      quickQuery.trim() && (
                        <button
                          type="button"
                          onClick={() => startNewPage(quickQuery.trim())}
                          style={{
                            backgroundColor: THEME.surfaceElevated,
                            color: THEME.link,
                            border: `1px solid ${THEME.border}`,
                            borderRadius: '6px',
                            padding: '0.3rem 0.65rem',
                            fontSize: '0.8rem',
                            cursor: 'pointer',
                          }}
                        >
                          + Create &ldquo;{quickQuery.trim()}&rdquo;
                        </button>
                      )
                    )}
                  </div>
                )}
            

              {isEditing ? (
                <form
                  onSubmit={handleSavePage}
                  style={{
                    backgroundColor: THEME.surface,
                    padding: '1.15rem',
                    borderRadius: '10px',
                    border: `1px solid ${THEME.border}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.85rem',
                  }}
                >
                  <h2
                    style={{
                      margin: 0,
                      fontFamily: 'Georgia, "Times New Roman", serif',
                    }}
                  >
                    {selectedPage
                      ? `Edit: ${selectedPage.title}`
                      : 'New Wiki Entry'}
                  </h2>

                  {unlinkedMentions.length > 0 && (
                    <div
                      style={{
                        backgroundColor: THEME.surfaceInset,
                        border: `1px solid ${THEME.border}`,
                        borderRadius: '6px',
                        padding: '0.6rem 0.8rem',
                        fontSize: '0.84rem',
                      }}
                    >
                      <div style={{ color: THEME.link, marginBottom: '0.35rem' }}>
                        Unlinked proper nouns detected:
                      </div>
                      <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                        {unlinkedMentions.map((m) => (
                          <span
                            key={m}
                            style={{
                              backgroundColor: THEME.surfaceElevated,
                              padding: '0.15rem 0.5rem',
                              borderRadius: '4px',
                            }}
                          >
                            {m}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
                    <input
                      required
                      placeholder="Title (e.g., Mara Vance)"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      style={{
                        ...inputStyle,
                        flex: 1,
                        minWidth: '200px',
                      }}
                    />
                    <select
                      value={category}
                      onChange={(e) => setCategory(e.target.value as WikiCategory)}
                      style={inputStyle}
                    >
                      {CATEGORIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>

                  <input
                    placeholder="1–2 sentence summary"
                    value={summary}
                    onChange={(e) => setSummary(e.target.value)}
                    style={inputStyle}
                  />

                  <textarea
                    rows={9}
                    placeholder="Details... Wrap related entries in [[Page Title]] to link them."
                    value={body}
                    onChange={(e) => setBody(e.target.value)}
                    style={{
                      ...inputStyle,
                      fontFamily: 'inherit',
                      lineHeight: 1.5,
                    }}
                  />

                  <input
                    placeholder="Tags (comma-separated)"
                    value={tagsInput}
                    onChange={(e) => setTagsInput(e.target.value)}
                    style={inputStyle}
                  />

                  <input
                    placeholder="Optional AI hint (e.g. just the first name)"
                    value={aiHint}
                    onChange={(e) => setAiHint(e.target.value)}
                    style={inputStyle}
                  />

                  <div style={{ display: 'flex', gap: '0.6rem' }}>
                    <button
                      type="submit"
                      style={{
                        backgroundColor: THEME.saveBtn,
                        color: '#fff',
                        border: 'none',
                        borderRadius: '7px',
                        padding: '0.5rem 1rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      Save Entry
                    </button>
                    <button
                      type="button"
                      onClick={() => setIsEditing(false)}
                      style={{
                        backgroundColor: THEME.surfaceElevated,
                        color: THEME.text,
                        border: `1px solid ${THEME.border}`,
                        borderRadius: '7px',
                        padding: '0.5rem 1rem',
                        cursor: 'pointer',
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : selectedPage ? (
                <article
                  style={{
                    backgroundColor: THEME.surface,
                    padding: '1.25rem',
                    borderRadius: '10px',
                    border: `1px solid ${THEME.border}`,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      marginBottom: '0.75rem',
                      gap: '0.5rem',
                    }}
                  >  
                    
                    {pageHistory.length > 0 && (
                      <button
                        type="button"
                        onClick={handleWikiBack}
                        style={{
                          backgroundColor: THEME.surfaceElevated,
                          border: `1px solid ${THEME.accent}`,
                          color: THEME.link,
                          borderRadius: '6px',
                          padding: '0.3rem 0.65rem',
                          fontSize: '0.82rem',
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        ← Back
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setSelectedPageId(null)}
                      style={{
                        backgroundColor: THEME.surfaceInset,
                        border: `1px solid ${THEME.border}`,
                        color: THEME.textMuted,
                        borderRadius: '6px',
                        padding: '0.3rem 0.65rem',
                        fontSize: '0.82rem',
                        cursor: 'pointer',

                      }}
                    >
                      ← All Categories
                    </button>

                    <div style={{ display: 'flex', gap: '0.45rem' }}>
                      <button
                        type="button"
                        onClick={() => {
                      startEditPage(selectedPage)
                    }}
                        style={{
                          backgroundColor: THEME.surfaceElevated,
                          color: THEME.text,
                          border: `1px solid ${THEME.border}`,
                          borderRadius: '6px',
                          padding: '0.35rem 0.75rem',
                          cursor: 'pointer',
                        }}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeletePage(selectedPage)}
                        style={{
                          backgroundColor: THEME.dangerBtn,
                          color: THEME.dangerText,
                          border: 'none',
                          borderRadius: '6px',
                          padding: '0.35rem 0.75rem',
                          cursor: 'pointer',
                        }}
                      >
                        Delete
                      </button>
                    </div>
                  </div>

                  <span
                    style={{
                      fontSize: '0.75rem',
                      textTransform: 'uppercase',
                      letterSpacing: '0.08em',
                      color: THEME.link,
                    }}
                  >
                    {selectedPage.category}
                  </span>
                  <h1
                    style={{
                      margin: '0.2rem 0 0.75rem',
                      fontFamily: 'Georgia, "Times New Roman", serif',
                    }}
                  >
                    {selectedPage.title}
                  </h1>

                  {selectedPage.summary && (
                    <p
                      style={{
                        backgroundColor: THEME.surfaceInset,
                        padding: '0.75rem 1rem',
                        borderRadius: '6px',
                        borderLeft: `3px solid ${THEME.accent}`,
                        color: THEME.textMuted,
                      }}
                    >
                      {renderLinkedText(selectedPage.summary)}
                    </p>
                  )}

                  <div
                    style={{
                      whiteSpace: 'pre-wrap',
                      lineHeight: 1.65,
                      marginTop: '1rem',
                    }}
                  >
                    {renderLinkedText(selectedPage.body)}
                  </div>

                  {selectedPage.tags.length > 0 && (
                    <div
                      style={{
                        marginTop: '1.25rem',
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: '0.4rem',
                      }}
                    >
                      {selectedPage.tags.map((tag) => (
                        <span
                          key={tag}
                          style={{
                            fontSize: '0.75rem',
                            backgroundColor: THEME.surfaceInset,
                            color: THEME.textMuted,
                            border: `1px solid ${THEME.borderSubtle}`,
                            padding: '0.2rem 0.55rem',
                            borderRadius: '999px',
                          }}
                        >
                          #{tag}
                        </span>
                      ))}
                    </div>
                  )}

                  {backlinks.length > 0 && (
                    <div
                      style={{
                        marginTop: '1.5rem',
                        paddingTop: '1rem',
                        borderTop: `1px solid ${THEME.borderSubtle}`,
                      }}
                    >
                      <div
                        style={{
                          fontSize: '0.82rem',
                          color: THEME.textMuted,
                          marginBottom: '0.45rem',
                        }}
                      >
                        Mentioned In:
                      </div>
                      <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                        {backlinks.map((b) => (
                          <button
                            key={b.id}
                            type="button"
                            onClick={() => openWikiPage(b.id ?? null)}
                            style={{
                              backgroundColor: THEME.surfaceInset,
                              color: THEME.link,
                              border: `1px solid ${THEME.border}`,
                              borderRadius: '6px',
                              padding: '0.28rem 0.65rem',
                              cursor: 'pointer',
                            }}
                          >
                            {b.title}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </article>
              ) : (
                <section style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
                  {allCategories.map((cat) => {
                    const catPages = pages.filter((p) => {
  const pageCats =
    Array.isArray(p.categories) && p.categories.length > 0
      ? p.categories
      : [p.category];
  return pageCats.includes(cat as WikiCategory);
});
                    const isOpen = expandedCategories[cat as WikiCategory];
                    return (
                      <div
                        key={cat}
                        style={{
                          backgroundColor: THEME.surface,
                          border: `1px solid ${THEME.border}`,
                          borderRadius: '8px',
                          overflow: 'hidden',
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            padding: '0.7rem 1rem',
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => toggleCategory(cat as WikiCategory)}
                            style={{
                              background: 'none',
                              border: 'none',
                              color: THEME.text,
                              fontFamily: 'Georgia, "Times New Roman", serif',
                              fontWeight: 700,
                              fontSize: '1.02rem',
                              cursor: 'pointer',
                              display: 'flex',
                              alignItems: 'center',
                              gap: '0.5rem',
                              padding: 0,
                            }}
                          >
                            <span style={{ color: THEME.link }}>
                              {isOpen ? '▾' : '▸'}
                            </span>
                            <span>{cat}</span>
                            <span
                              style={{
                                fontFamily: 'system-ui, sans-serif',
                                fontSize: '0.78rem',
                                color: THEME.textMuted,
                                fontWeight: 400,
                              }}
                            >
                              ({catPages.length})
                            </span>
                          </button>

                          <div style={{ display: 'flex', gap: '0.35rem', alignItems: 'center' }}>
  <button
    type="button"
    onClick={() => startNewPage('', normalizeCategory(cat))}
    style={{
      backgroundColor: THEME.surfaceInset,
      border: `1px solid ${THEME.border}`,
      color: THEME.textMuted,
      borderRadius: '5px',
      padding: '0.2rem 0.55rem',
      fontSize: '0.78rem',
      cursor: 'pointer',
    }}
  >
    + Add
  </button>

  <button
    type="button"
    onClick={() => handleStartEditCategory(cat)}
    style={{
      backgroundColor: THEME.surfaceInset,
      border: `1px solid ${THEME.border}`,
      color: THEME.link,
      borderRadius: '5px',
      padding: '0.2rem 0.55rem',
      fontSize: '0.78rem',
      cursor: 'pointer',
    }}
  >
    Edit
  </button>

  <button
  type="button"
  onClick={() => handleDeleteCategory(cat)}
  title={`Delete ${cat}`}
  style={{
    backgroundColor: THEME.dangerBtn,
    border: `1px solid ${THEME.borderSubtle}`,
    color: THEME.dangerText,
    borderRadius: '5px',
    padding: '0.2rem 0.55rem',
    fontSize: '0.78rem',
    cursor: 'pointer',
  }}
>
  Delete
</button>
</div>
</div>

{editingCategoryName === cat && (
  <form
    onSubmit={handleSaveEditedCategory}
    style={{
      borderTop: `1px solid ${THEME.borderSubtle}`,
      backgroundColor: THEME.surfaceInset,
      padding: '0.6rem 0.9rem',
      display: 'flex',
      flexDirection: 'column',
      gap: '0.45rem',
    }}
  >
    <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
      <input
  type="text"
  value={editCategoryName}
  onChange={(e) => setEditCategoryName(e.target.value)}
  placeholder="Category name"
  style={{
    ...inputStyle,
    flex: '1 1 160px',
    minWidth: 0,
  }}
/>
      <input
        type="text"
        value={editCategoryHint}
        onChange={(e) => setEditCategoryHint(e.target.value)}
        placeholder="Keywords for AI linking (optional)"
        style={{
          ...inputStyle,
          flex: '1 1 180px',
          minWidth: 0,
        }}
      />
    </div>

    <div style={{ display: 'flex', gap: '0.45rem', justifyContent: 'flex-end' }}>
      <button
        type="button"
        onClick={() => setEditingCategoryName(null)}
        style={{
          backgroundColor: THEME.surfaceElevated,
          color: THEME.textMuted,
          border: `1px solid ${THEME.border}`,
          borderRadius: '6px',
          padding: '0.28rem 0.65rem',
          fontSize: '0.78rem',
          cursor: 'pointer',
        }}
      >
        Cancel
      </button>
      <button
        type="submit"
        style={{
          backgroundColor: THEME.saveBtn,
          color: '#fff',
          border: 'none',
          borderRadius: '6px',
          padding: '0.28rem 0.75rem',
          fontSize: '0.78rem',
          fontWeight: 600,
          cursor: 'pointer',
        }}
      >
        Save
      </button>
    </div>
  </form>
)}

                        {isOpen && (
                          <div
                            style={{
                              borderTop: `1px solid ${THEME.borderSubtle}`,
                              padding: '0.5rem 0.75rem',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: '0.35rem',
                            }}
                          >
                            {catPages.length === 0 ? (
                              <div
                                style={{
                                  fontSize: '0.85rem',
                                  color: THEME.textDim,
                                  padding: '0.25rem',
                                }}
                              >
                                No {cat.toLowerCase()} entries yet.
                              </div>
                            ) : (
                              catPages.map((p) => (
                                <button
                                  key={p.id}
                                  type="button"
                                  onClick={() => openWikiPage(p.id ?? null)}
                                  style={{
                                    textAlign: 'left',
                                    backgroundColor: THEME.surfaceInset,
                                    border: `1px solid ${THEME.borderSubtle}`,
                                    borderRadius: '6px',
                                    padding: '0.55rem 0.75rem',
                                    color: THEME.text,
                                    cursor: 'pointer',
                                  }}
                                >
                                  <div style={{ fontWeight: 600 }}>{p.title}</div>
                                  {p.summary && (
                                    <div
                                      style={{
                                        fontSize: '0.82rem',
                                        color: THEME.textMuted,
                                        marginTop: '0.15rem',
                                      }}
                                    >
                                      {p.summary}
                                    </div>
                                  )}
                                </button>
                              ))
                            )}
                          </div>                    
                        )}
                      </div>
                    );
                  })}                                  
                  </section>
              )}
    </div>
  )}

          {activeView === 'scholar' && (
            <section
              style={{
                display: 'flex',
                flexDirection: 'column',
                height: 'calc(100vh - 145px)',
                gap: '0.85rem',
              }}
            >
              <div
                style={{
                  backgroundColor: THEME.surface,
                  border: `1px solid ${THEME.border}`,
                  borderRadius: '10px',
                  padding: '0.75rem 1rem',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                }}
              >
                <div>
                  <h2
                    style={{
                      margin: 0,
                      fontFamily: 'Georgia, "Times New Roman", serif',
                    }}
                  >
                    Scholar Chat
                  </h2>
                  <span style={{ fontSize: '0.82rem', color: THEME.textMuted }}>
                    Connected to {PROVIDER_PRESETS[settings.provider].label} (
                    {settings.model})
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setChatHistory([
                      {
                        id: crypto.randomUUID(),
                        role: 'assistant',
                        content: 'Scroll cleared. What shall we explore next?',
                      },
                    ])
                  }
                  style={{
                    backgroundColor: THEME.surfaceInset,
                    color: THEME.textMuted,
                    border: `1px solid ${THEME.border}`,
                    borderRadius: '6px',
                    padding: '0.35rem 0.7rem',
                    fontSize: '0.8rem',
                    cursor: 'pointer',
                  }}
                >
                  Clear Chat
                </button>
              </div>

              <div
                style={{
                  flex: 1,
                  overflowY: 'auto',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.85rem',
                  padding: '0.85rem',
                  backgroundColor: THEME.surface,
                  borderRadius: '10px',
                  border: `1px solid ${THEME.border}`,
                }}
              >
                {chatHistory.map((msg) => (
                  <div
                    key={msg.id}
                    style={{
                      alignSelf: msg.role === 'user' ? 'flex-end' : 'flex-start',
                      maxWidth: '85%',
                      backgroundColor:
                        msg.role === 'user'
                          ? THEME.primaryBtn
                          : THEME.surfaceInset,
                      color: THEME.text,
                      padding: '0.75rem 0.95rem',
                      borderRadius: '10px',
                      border: `1px solid ${
                        msg.role === 'user' ? THEME.accent : THEME.borderSubtle
                      }`,
                    }}
                  >
                    {msg.role === 'assistant' ? (
  formatScholarMarkdown(msg.content)
) : (
  <div style={{ whiteSpace: 'pre-wrap', lineHeight: 1.55 }}>{msg.content}</div>
)}

                    {msg.sources && msg.sources.length > 0 && (
                      <div
                        style={{
                          marginTop: '0.55rem',
                          display: 'flex',
                          gap: '0.35rem',
                          flexWrap: 'wrap',
                        }}
                      >
                        {msg.sources.map((src) => (
                          <button
                            key={src.pageId}
                            type="button"
                            onClick={() => {
                              openWikiPage(src.pageId);
                              setIsEditing(false);
                              setActiveView('scribe');
                            }}
                            style={{
                              backgroundColor: THEME.surfaceElevated,
                              color: THEME.link,
                              border: `1px solid ${THEME.border}`,
                              borderRadius: '5px',
                              padding: '0.18rem 0.5rem',
                              fontSize: '0.75rem',
                              cursor: 'pointer',
                            }}
                          >
                            Source: {src.pageTitle}
                          </button>
                        ))}
                      </div>
                    )}

                    {msg.suggestAddToWiki && msg.wikiDraftSeed && (
                      <div
                        style={{
                          marginTop: '0.7rem',
                          paddingTop: '0.6rem',
                          borderTop: `1px solid ${THEME.borderSubtle}`,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '0.65rem',
                          flexWrap: 'wrap',
                        }}
                      >
                        <span style={{ fontSize: '0.84rem', color: THEME.link }}>
                          Would you like me to add this to the Wiki?
                        </span>
                        <button
                          type="button"
                          onClick={() => handleCommitLoreToWiki(msg.wikiDraftSeed!)}
                          style={{
                            backgroundColor: THEME.tealBtn,
                            color: '#fff',
                            border: 'none',
                            borderRadius: '6px',
                            padding: '0.32rem 0.7rem',
                            fontSize: '0.8rem',
                            fontWeight: 600,
                            cursor: 'pointer',
                          }}
                        >
                          {isCommittingLore ? 'Committing...' : 'Commit to Wiki'}
                        </button>
                      </div>
                    )}
                  </div>
                ))}

                {isChatting && (
                  <div style={{ color: THEME.textMuted, fontSize: '0.88rem' }}>
                    The Scholar is consulting the scrolls...
                  </div>
                )}
              </div>

              <form
                onSubmit={handleScholarSend}
                style={{ display: 'flex', gap: '0.6rem', alignItems: 'flex-end' }}
            >
              <textarea
                rows={1}
                placeholder="Brainstorm a plot twist, ask about campaign lore, or share notes..."
                value={chatInput}
                onChange={(e) => {
                  setChatInput(e.target.value);
                  e.target.style.height = 'auto';
                  e.target.style.height = `${Math.min(e.target.scrollHeight, 180)}px`;
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    e.currentTarget.style.height = 'auto';
                    e.currentTarget.form?.requestSubmit();
                  }
                }}
                style={{
                  ...inputStyle,
                  flex: 1,
                  minWidth: 0,
                  backgroundColor: THEME.surface,
                  resize: 'none',
                  overflowY: 'auto',
                  lineHeight: 1.45,
                  fontFamily: 'inherit',
                  maxHeight: '180px',
                }}
              />
                <button
                  type="submit"
                  disabled={isChatting}
                  style={{
                    backgroundColor: THEME.primaryBtn,
                    color: '#fffbeb',
                    border: `1px solid ${THEME.accent}`,
                    borderRadius: '8px',
                    padding: '0.65rem 1.15rem',
                    fontWeight: 600,
                    cursor: isChatting ? 'not-allowed' : 'pointer',
                  }}
                >
                  Send
                </button>
              </form>
            </section>
          )}

          {activeView === 'options' && (
            <section style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
              <h2
                style={{
                  margin: 0,
                  fontFamily: 'Georgia, "Times New Roman", serif',
                }}
              >
                Options
              </h2>

              <form
                onSubmit={handleSaveSettings}
                style={{
                  backgroundColor: THEME.surface,
                  padding: '1.1rem',
                  borderRadius: '10px',
                  border: `1px solid ${THEME.border}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.85rem',
                }}
              >
                <strong>Scholar API Configuration</strong>

                <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                  <span style={{ fontSize: '0.84rem', color: THEME.textMuted }}>
                    Provider
                  </span>
                  <select
                    value={settings.provider}
                    onChange={(e) =>
                      handleProviderChange(e.target.value as CloudProvider)
                    }
                    style={inputStyle}
                  >
                    <option value="gemini">{PROVIDER_PRESETS.gemini.label}</option>
                    <option value="groq">{PROVIDER_PRESETS.groq.label}</option>
                  </select>
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                  <span style={{ fontSize: '0.84rem', color: THEME.textMuted }}>
                    API Key (stored locally on device)
                  </span>
                  <input
                    type="password"
                    placeholder={PROVIDER_PRESETS[settings.provider].placeholder}
                    value={settings.apiKey}
                    onChange={(e) =>
                      setSettings((prev) => ({ ...prev, apiKey: e.target.value }))
                    }
                    style={inputStyle}
                  />
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                  <span style={{ fontSize: '0.84rem', color: THEME.textMuted }}>
                    Model ID
                  </span>
                  <input
                    type="text"
                    value={settings.model}
                    onChange={(e) =>
                      setSettings((prev) => ({ ...prev, model: e.target.value }))
                    }
                    style={inputStyle}
                  />
                </label>

                <div>
                  <button
                    type="submit"
                    style={{
                      backgroundColor: THEME.saveBtn,
                      color: '#fff',
                      border: 'none',
                      borderRadius: '7px',
                      padding: '0.5rem 1rem',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    Save API Settings
                  </button>
                </div>
              </form>

              <div style={{ marginTop: '0.6rem', marginBottom: '0.85rem', fontSize: '0.82rem', color: THEME.textMuted }}>
  <span>Need a free key? </span>
  <a
    href="https://aistudio.google.com/api-keys"
    target="_blank"
    rel="noopener noreferrer"
    style={{ color: THEME.link, textDecoration: 'underline' }}
  >
    Open Google AI Studio API Keys
  </a>
  <span> — sign in, create a key, paste it above, and save.</span>
</div>

<div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.6rem', alignItems: 'center' }}>
  <button
    type="button"
    onClick={handleTestConnection}
    disabled={isTestingKey}
    style={{
      padding: '0.55rem 0.9rem',
      borderRadius: '6px',
      border: `1px solid ${THEME.border}`,
      backgroundColor: THEME.surface,
      color: THEME.text,
      cursor: isTestingKey ? 'not-allowed' : 'pointer',
      opacity: isTestingKey ? 0.7 : 1,
    }}
  >
    {isTestingKey ? 'Testing...' : 'Test Connection'}
  </button>
</div>

{keyTestResult && (
  <p
    style={{
      marginTop: '0.6rem',
      marginBottom: 0,
      fontSize: '0.82rem',
      color: keyTestResult.ok ? '#4ade80' : '#f87171',
    }}
  >
    {keyTestResult.message}
  </p>
)}

              <div
                style={{
                  backgroundColor: THEME.surface,
                  padding: '1.1rem',
                  borderRadius: '10px',
                  border: `1px solid ${THEME.border}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.65rem',
                }}
              >
                <strong>Local Vector Index & Storage</strong>
                <div style={{ fontSize: '0.88rem', color: THEME.textMuted }}>
                  Wiki Scrolls: <strong>{pages.length}</strong> · Indexed Chunks:{' '}
                  <strong>{chunkCount}</strong> · Embedding Model:{' '}
                  <code>{settings.localEmbeddingModel}</code>
                </div>
                <div>
                  <button
                    type="button"
                    disabled={isIndexing || pages.length === 0}
                    onClick={handleReindexAll}
                    style={{
                      backgroundColor: THEME.tealBtn,
                      color: '#fff',
                      border: 'none',
                      borderRadius: '7px',
                      padding: '0.45rem 0.9rem',
                      fontWeight: 600,
                      cursor:
                        isIndexing || pages.length === 0
                          ? 'not-allowed'
                          : 'pointer',
                    }}
                  >
                    {isIndexing ? 'Indexing...' : 'Rebuild Local Vector Index'}
                  </button>
                </div>
              </div>

              <div
                style={{
                  backgroundColor: THEME.surface,
                  padding: '1.1rem',
                  borderRadius: '10px',
                  border: `1px solid ${THEME.border}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.65rem',
                }}
              >
                <strong>Campaign Backup & Export</strong>
                <p style={{ margin: 0, fontSize: '0.86rem', color: THEME.textMuted }}>
                  iOS Safari can clear offline storage if an app goes unused for
                  weeks. Export a JSON backup periodically to keep your campaign
                  safe.
                </p>
                <div style={{ display: 'flex', gap: '0.65rem', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={handleExportJson}
                    style={{
                      backgroundColor: THEME.surfaceInset,
                      color: THEME.text,
                      border: `1px solid ${THEME.border}`,
                      borderRadius: '7px',
                      padding: '0.45rem 0.85rem',
                      cursor: 'pointer',
                    }}
                  >
                    Export JSON Backup
                  </button>

                  <label
                    style={{
                      backgroundColor: THEME.surfaceInset,
                      color: THEME.text,
                      border: `1px solid ${THEME.border}`,
                      borderRadius: '7px',
                      padding: '0.45rem 0.85rem',
                      cursor: 'pointer',
                    }}
                  >
                    Import JSON Backup
                    <input
                      type="file"
                      accept="application/json"
                      onChange={handleImportJson}
                      style={{ display: 'none' }}
                    />
                  </label>

                  <button
                    type="button"
                    onClick={handleExportMarkdown}
                    style={{
                      backgroundColor: THEME.surfaceInset,
                      color: THEME.text,
                      border: `1px solid ${THEME.border}`,
                      borderRadius: '7px',
                      padding: '0.45rem 0.85rem',
                      cursor: 'pointer',
                    }}
                  >
                    Export Readable Markdown
                  </button>
                </div>
              </div>

              <div
                style={{
                  backgroundColor: THEME.surface,
                  padding: '1.1rem',
                  borderRadius: '10px',
                  border: `1px solid ${THEME.border}`,
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                }}
              >
                <div>
                  <strong>Table Text Size</strong>
                  <div style={{ fontSize: '0.84rem', color: THEME.textMuted }}>
                    Increase readability on mobile screens during live sessions.
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setFontScale((prev) =>
                      prev === 'normal' ? 'large' : 'normal'
                    )
                  }
                  style={{
                    backgroundColor: THEME.surfaceInset,
                    color: THEME.link,
                    border: `1px solid ${THEME.border}`,
                    borderRadius: '7px',
                    padding: '0.45rem 0.85rem',
                    cursor: 'pointer',
                  }}
                >
                  {fontScale === 'normal' ? 'Normal (15px)' : 'Large (17px)'}
                </button>
              </div>
            </section>
          )}
          
        </main>
      </div>
    </div>
  );
}