import {
  db,
  ensureDefaultSettings,
  type CloudProvider,
  type WikiCategory,
} from '../db/database';
import type { RetrievedContext } from '../rag/indexer';

export interface DraftedWikiEntry {
  title: string;
  category: WikiCategory;
  summary: string;
  body: string;
  tags: string[];
  unlinkedMentions: string[];
}

async function callCloudLLM(
  systemPrompt: string,
  userPrompt: string,
  jsonMode = false
): Promise<string> {
  const settings = await ensureDefaultSettings();
  const apiKey = settings.apiKey.trim();

  if (!apiKey) {
    throw new Error(
      'Missing API key. Open Settings and paste a free Gemini AI Studio or Groq API key.'
    );
  }

  if (settings.provider === 'gemini') {
    const model = settings.model || 'gemini-2.5-flash-lite';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: systemPrompt }],
        },
        contents: [
          {
            role: 'user',
            parts: [{ text: userPrompt }],
          },
        ],
        generationConfig: {
          temperature: jsonMode ? 0.2 : 0.7,
          ...(jsonMode ? { responseMimeType: 'application/json' } : {}),
        },
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Gemini API error (${res.status}): ${errText}`);
    }

    const data = await res.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) throw new Error('Gemini returned an empty response.');
    return text;
  }

  // Groq (OpenAI-compatible endpoint)
  const model = settings.model || 'llama-3.3-70b-versatile';
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: jsonMode ? 0.2 : 0.7,
      ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Groq API error (${res.status}): ${errText}`);
  }

  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content;
  if (!text) throw new Error('Groq returned an empty response.');
  return text;
}

/**
 * Flow A: Small Local Indexer -> Big Cloud Model
 * Answers a DM question grounded in locally retrieved wiki excerpts.
 */
export async function askCampaignAssistant(
  question: string,
  contexts: RetrievedContext[]
): Promise<string> {
  const systemPrompt = `You are a sharp, collaborative Dungeons & Dragons assistant helping a Dungeon Master at the table.
- Treat WIKI CONTEXT as established campaign canon.
- If the wiki context does not contain the answer, say so clearly before offering ideas.`;

  const contextBlock =
    contexts.length > 0
      ? contexts
          .map(
            (c) =>
              `[Source: ${c.category}/${c.pageTitle}]\nSummary: ${c.summary}\nExcerpt: ${c.excerpt}`
          )
          .join('\n---\n')
      : '[No matching wiki entries found]';

  const userPrompt = `WIKI CONTEXT:\n${contextBlock}\n\nDM QUESTION:\n${question}`;

  return callCloudLLM(systemPrompt, userPrompt, false);
}

/**
 * Deterministic local linker: wraps existing wiki page titles in [[Title]]
 * without letting an LLM invent fake page links.
 */
function autoLinkExistingPages(
  text: string,
  existingTitles: string[],
  selfTitle: string
): string {
  let result = text;
  // Sort longest titles first so multi-word titles match before single words
  const sorted = [...existingTitles]
    .filter((t) => t.toLowerCase() !== selfTitle.toLowerCase())
    .sort((a, b) => b.length - a.length);

  for (const title of sorted) {
    const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Match whole word/phrase not already inside [[...]]
    const regex = new RegExp(`(?<!\\[\\[)\\b(${escaped})\\b(?!\\]\\])`, 'gi');
    result = result.replace(regex, (match) => `[[${title === match ? title : `${title}|${match}`}]]`);
  }

  return result;
}

/**
 * Flow B: Big Cloud Model (distill rough notes) -> Local Indexer (auto-link real pages)
 */
export async function draftWikiFromNotes(
  campaignId: number,
  roughNotes: string
): Promise<DraftedWikiEntry> {
  const existingPages = await db.pages
    .where('campaignId')
    .equals(campaignId)
    .toArray();
  const existingTitles = existingPages.map((p) => p.title);

const systemPrompt = [
    'You are a structured campaign archivist for a D&D Dungeon Master.',
    'Convert the DM rough notes into a clean JSON wiki entry.',
    'Return ONLY valid JSON matching this exact schema:',
    '{',
    '  "title": string,',
    '  "category": "Overworld/Lore" | "Locations" | "Factions" | "NPCs" | "Monsters" | "Characters" | "Points of Interest",',
    '  "summary": string,',
    '  "body": string,',
    '  "tags": string[],',
    '  "unlinkedMentions": string[]',
    '}',
    '',
    'Category rules:',
    '- "Characters": ONLY playable characters and allies in the Party.',
    '- "NPCs": non-party characters (townsfolk, patrons, quest-givers, rivals, or other non-party figures).',
    '- "Monsters": creatures, beasts, fiends, undead, constructs, or enemy stat/lore entries.',
    '- "Locations": major regions, cities, towns, dungeons, keeps, or settlements.',
    '- "Points of Interest": specific landmarks, taverns, shrines, rooms, traps, or notable spots.',
    '- "Factions": guilds, noble houses, cults, armies, or organizations.',
    '- "Overworld/Lore": world history, cosmology, planar/magic rules, travel lore, and campaign background.',
  ].join('\n');

  const userPrompt = `EXISTING WIKI PAGE TITLES (for reference):
${existingTitles.length > 0 ? existingTitles.join(', ') : '(None yet)'}

DM ROUGH NOTES:
${roughNotes}`;

  const rawJson = await callCloudLLM(systemPrompt, userPrompt, true);
  const parsed = JSON.parse(rawJson);

const validCategories: WikiCategory[] = [
  'Overworld/Lore',
  'Locations',
  'Factions',
  'NPCs',
  'Monsters',
  'Characters',
  'Points of Interest',
];
  const category: WikiCategory = validCategories.includes(parsed.category)
    ? parsed.category
    : 'Lore';

  const title = String(parsed.title || 'Untitled Entry').trim();
  const linkedSummary = autoLinkExistingPages(
    String(parsed.summary || '').trim(),
    existingTitles,
    title
  );
  const linkedBody = autoLinkExistingPages(
    String(parsed.body || '').trim(),
    existingTitles,
    title
  );

  const existingLower = new Set(existingTitles.map((t) => t.toLowerCase()));
  const properNouns: string[] = Array.isArray(parsed.properNouns)
    ? parsed.properNouns.map(String)
    : [];
  const unlinkedMentions = properNouns.filter(
    (n) =>
      n.toLowerCase() !== title.toLowerCase() &&
      !existingLower.has(n.toLowerCase())
  );

  return {
    title,
    category,
    summary: linkedSummary,
    body: linkedBody,
    tags: Array.isArray(parsed.tags) ? parsed.tags.map(String) : [],
    unlinkedMentions,
  };
}

export const PROVIDER_PRESETS: Record<
  CloudProvider,
  { label: string; defaultModel: string; placeholder: string }
> = {
  gemini: {
    label: 'Google AI Studio (Gemini)',
    defaultModel: 'gemini-2.5-flash-lite',
    placeholder: 'AIzaSy...',
  },
  groq: {
    label: 'Groq (Fast Open Models)',
    defaultModel: 'llama-3.3-70b-versatile',
    placeholder: 'gsk_...',
  },
}
export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  sources?: RetrievedContext[];
  suggestAddToWiki?: boolean;
  wikiDraftSeed?: string;
}

/**
 * Scholar Chat: Multi-turn Gemini/Groq consultation grounded in retrieved wiki context.
 * Automatically detects whether the user is sharing new lore/notes and appends an
 * optional "Would you like me to add this to the Wiki?" prompt.
 */
export async function sendScholarChat(
  campaignId: number,
  history: ChatMessage[],
  latestUserMessage: string,
  contexts: RetrievedContext[]
): Promise<{ reply: string; suggestAddToWiki: boolean }> {
  const campaignPages = await db.pages
    .where('campaignId')
    .equals(campaignId)
    .toArray();
  const knownTitles = campaignPages.map((p) => p.title);
  const systemPrompt = `You are a straight-forward Dungeons & Dragons assistant helping a Dungeon Master at the table.
- Your personality is direct in your tasks, and you are not exuberant.
- Do not give commentary or input on what the Dungeon Master tells, but simply perform your task.
- Do not greet the DM.
- Treat WIKI CONTEXT as established campaign canon.
- If the wiki context does not contain the answer, say so clearly.
- Avoid embellishment or dramatization.
- Do not make suggestions under any circumstance unless asked explicitly
- You may draw on real-world history, mythology, folklore, or creative improv when brainstorming, clearly distinguishing campaign canon from new ideas.
- Keep responses practical, clear, and easy to scan at the table.
- IMPORTANT: At the very end of your response, on a new line, output the exact tag [[OFFER_WIKI_SAVE]] ONLY IF the user's message introduced new campaign lore, an NPC, location, item, faction, or session event that sounds worth saving to their campaign wiki—OR if you just helped them brainstorm concrete new canon they might want to keep. Do NOT include that tag for simple questions, rules lookups, or pure retrieval queries.`;

  const contextBlock =
    contexts.length > 0
      ? contexts
          .map(
            (c) =>
              `[${c.category}: ${c.pageTitle}] Summary: ${c.summary} | Excerpt: ${c.excerpt}`
          )
          .join('\n')
      : '(No matching wiki entries found)';

  const recentTranscript = history
    .slice(-6)
    .map((m) => `${m.role === 'user' ? 'DM' : 'Scholar'}: ${m.content}`)
    .join('\n\n');

  const userPrompt = `KNOWN CAMPAIGN PAGES:\n${
    knownTitles.length > 0 ? knownTitles.join(', ') : '(None yet)'
  }\n\nWIKI CONTEXT:\n${contextBlock}\n\nRECENT CONVERSATION:\n${
    recentTranscript || '(New conversation)'
  }\n\nDM MESSAGE:\n${latestUserMessage}`;

  const raw = await callCloudLLM(systemPrompt, userPrompt, false);
  const tag = '[[OFFER_WIKI_SAVE]]';
  const suggestAddToWiki = raw.includes(tag);
  const cleanedReply = raw.replace(tag, '').trim();
  const fallbackReply = suggestAddToWiki
  ? 'Lore notes received. Ready to extract and commit entities to the Wiki.'
  : '(No response text returned; try rephrasing or resending.)';

return {
  reply: cleanedReply || fallbackReply,
  suggestAddToWiki,
};
}