import { env, pipeline, type FeatureExtractionPipeline } from '@huggingface/transformers';

// Ensure models load cleanly from Hugging Face CDN and cache in browser CacheStorage
env.allowLocalModels = false;

let extractor: FeatureExtractionPipeline | null = null;
let loadedModelId = '';

async function getExtractor(modelId: string) {
  if (!extractor || loadedModelId !== modelId) {
    self.postMessage({ type: 'status', message: `Loading local index model (${modelId})...` });
    extractor = await pipeline('feature-extraction', modelId, {
      dtype: 'q8', // Small quantized footprint, fast on CPU/WASM
    });
    loadedModelId = modelId;
    self.postMessage({ type: 'status', message: 'Local index ready.' });
  }
  return extractor;
}

self.onmessage = async (event: MessageEvent<{ id: string; texts: string[]; modelId: string }>) => {
  const { id, texts, modelId } = event.data;
  try {
    const model = await getExtractor(modelId);
    const vectors: number[][] = [];

    for (const text of texts) {
      const output = await model(text, { pooling: 'mean', normalize: true });
      vectors.push(Array.from(output.data as Float32Array));
    }

    self.postMessage({ id, type: 'result', vectors });
  } catch (err) {
    self.postMessage({
      id,
      type: 'error',
      error: err instanceof Error ? err.message : String(err),
    });
  }
};