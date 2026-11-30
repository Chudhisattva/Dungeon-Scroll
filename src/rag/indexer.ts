import { pipeline, type FeatureExtractionPipeline } from '@huggingface/transformers';
import {
  db,
  ensureDefaultSettings,
  type WikiCategory,
  type WikiChunk,
  type WikiPage,
} from '../db/database';

export interface RetrievedContext {
  pageId: number;
  pageTitle: string;
  category: WikiCategory;
  summary: string;
  excerpt: string;
  score: number;
}

type IndexStatusListener = (status: string) => void;
const statusListeners = new Set<IndexStatusListener>();

export function onIndexStatus(listener: IndexStatusListener): () => void {
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
}

function emitIndexStatus(status: string) {
  for (const listener of statusListeners) {
    listener(status);
  }
}

let extractorPromise: Promise<FeatureExtractionPipeline> | null = null;
let loadedModelId = '';

async function getExtractor(): Promise<FeatureExtractionPipeline> {
  const settings = await ensureDefaultSettings();
  const modelId = settings.localEmbeddingModel || 'Xenova/all-MiniLM-L6-v2';

  if (!extractorPromise || loadedModelId !== modelId) {
    loadedModelId = modelId;
    emitIndexStatus(`Loading local model (${modelId})...`);
    extractorPromise = pipeline('feature-extraction', modelId, {
      dtype: 'fp32',
    });
  }

  return extractorPromise;
}

function chunkPage(page: WikiPage, maxChars = 650, overlap = 100): string[] {
  const header = `${page.title} [${page.category}]${
    page.summary ? ` — ${page.summary}` : ''
  }`;
  const cleanBody = (page.body || '').trim();
  const fullText = cleanBody ? `${header}\n\n${cleanBody}` : header;

  if (fullText.length <= maxChars) {
    return [fullText];
  }

  const chunks: string[] = [];
  let start = 0;

  while (start < fullText.length) {
    const end = Math.min(start + maxChars, fullText.length);
    const slice = fullText.slice(start, end).trim();
    if (slice) {
      chunks.push(slice);
    }
    if (end >= fullText.length) break;
    start = Math.max(end - overlap, start + 1);
  }

  return chunks;
}

function dotProduct(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < len; i++) {
    sum += a[i] * b[i];
  }
  return sum;
}

async function embedTexts(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  const extractor = await getExtractor();
  const vectors: number[][] = [];

  for (const text of texts) {
    const output = await extractor(text, {
      pooling: 'mean',
      normalize: true,
    });
    vectors.push(Array.from(output.data as Float32Array));
  }

  return vectors;
}

export async function indexWikiPage(page: WikiPage): Promise<void> {
  if (!page.id) return;

  const textChunks = chunkPage(page);
  const vectors = await embedTexts(textChunks);
  const now = Date.now();

  await db.transaction('rw', db.chunks, async () => {
    await db.chunks.where('pageId').equals(page.id!).delete();
    const rows: WikiChunk[] = textChunks.map((text: string, idx: number) => ({
      campaignId: page.campaignId,
      pageId: page.id!,
      pageTitle: page.title,
      category: page.category,
      chunkIndex: idx,
      text,
      embedding: vectors[idx],
      updatedAt: now,
    }));
    await db.chunks.bulkAdd(rows);
  });
}

export async function reindexCampaignPages(campaignId: number): Promise<number> {
  const pages = await db.pages.where('campaignId').equals(campaignId).toArray();
  for (const page of pages) {
    await indexWikiPage(page);
  }
  return pages.length;
}

export async function searchWikiContext(
  campaignId: number,
  query: string,
  topK = 4
): Promise<RetrievedContext[]> {
  const allChunks = await db.chunks
    .where('campaignId')
    .equals(campaignId)
    .toArray();
  if (allChunks.length === 0) return [];

  const [queryVec] = await embedTexts([query]);
  const queryTerms = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2);

  const scored = allChunks
    .filter(
      (c: WikiChunk) => Array.isArray(c.embedding) && c.embedding.length > 0
    )
    .map((chunk: WikiChunk) => {
      const semantic = dotProduct(queryVec, chunk.embedding!);
      const lowerText = chunk.text.toLowerCase();
      const keywordHits = queryTerms.filter((t) => lowerText.includes(t)).length;
      const keywordBoost =
        queryTerms.length > 0 ? (keywordHits / queryTerms.length) * 0.15 : 0;

      return {
        chunk,
        score: semantic + keywordBoost,
      };
    })
    .sort((a: { score: number }, b: { score: number }) => b.score - a.score);

  const seenPages = new Set<number>();
  const results: RetrievedContext[] = [];

  for (const item of scored) {
    if (seenPages.has(item.chunk.pageId)) continue;
    if (item.score < 0.25) continue;

    const page = await db.pages.get(item.chunk.pageId);
    if (!page || page.campaignId !== campaignId) continue;

    seenPages.add(item.chunk.pageId);
    results.push({
      pageId: page.id!,
      pageTitle: page.title,
      category: page.category,
      summary: page.summary,
      excerpt: item.chunk.text,
      score: Number(item.score.toFixed(3)),
    });

    if (results.length >= topK) break;
  }

  return results;
}