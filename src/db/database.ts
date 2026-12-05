import Dexie, { type Table } from 'dexie';

export type WikiCategory =
  | 'Overworld/Lore'
  | 'Locations'
  | 'Factions'
  | 'NPCs'
  | 'Monsters'
  | 'Characters'
  | 'Points of Interest';

export interface CampaignProfile {
  id?: number;
  name: string;
  createdAt: number;
  updatedAt: number;
}

export interface WikiPage {
  id?: number;
  campaignId: number;
  title: string;
  category: WikiCategory;
  categories?: WikiCategory[];
  summary: string;
  body: string;
  tags: string[];
  links: string[];
  createdAt: number;
  updatedAt: number;
}

export interface WikiChunk {
  id?: number;
  campaignId: number;
  pageId: number;
  pageTitle: string;
  category: WikiCategory;
  chunkIndex: number;
  text: string;
  embedding?: number[];
  updatedAt: number;
}

export type CloudProvider = 'gemini' | 'groq';

export interface AppSettings {
  id: string;
  provider: CloudProvider;
  apiKey: string;
  model: string;
  localEmbeddingModel: string;
}

export class DungeonScrollsDB extends Dexie {
  campaigns!: Table<CampaignProfile, number>;
  pages!: Table<WikiPage, number>;
  chunks!: Table<WikiChunk, number>;
  settings!: Table<AppSettings, string>;

  constructor() {
    super('DungeonScrollsDB');

    this.version(1).stores({
      pages: '++id, title, category, updatedAt, *links, *tags',
      chunks: '++id, pageId, category, updatedAt',
      settings: 'id',
    });

    this.version(2)
      .stores({
        campaigns: '++id, name, updatedAt',
        pages: '++id, campaignId, title, category, updatedAt, *links, *tags',
        chunks: '++id, campaignId, pageId, category, updatedAt',
        settings: 'id',
      })
      .upgrade(async (tx) => {
        const existingPages = await tx.table('pages').toArray();
        if (existingPages.length > 0) {
          const now = Date.now();
          const legacyCampaignId = (await tx.table('campaigns').add({
            name: 'Default Campaign',
            createdAt: now,
            updatedAt: now,
          })) as number;

          await tx.table('pages').toCollection().modify((page) => {
            if (page.campaignId == null) {
              page.campaignId = legacyCampaignId;
            }
          });

          await tx.table('chunks').toCollection().modify((chunk) => {
            if (chunk.campaignId == null) {
              chunk.campaignId = legacyCampaignId;
            }
          });
        }
      });
  }
}

export const db = new DungeonScrollsDB();

export async function ensureDefaultSettings(): Promise<AppSettings> {
  const existing = await db.settings.get('default');
  if (existing) return existing;

  const defaults: AppSettings = {
    id: 'default',
    provider: 'gemini',
    apiKey: '',
    model: 'gemini-3.5-flash-lite',
    localEmbeddingModel: 'Xenova/all-MiniLM-L6-v2',
  };
  await db.settings.put(defaults);
  return defaults;
}