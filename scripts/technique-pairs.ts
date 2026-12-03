// Scores fixtures/technique-pairs.ts with the real embedding model and the word-overlap
// fallback, to check TECHNIQUE_SIMILAR_MIN_COSINE and TECHNIQUE_SIMILAR_MIN_WORD_OVERLAP.
// Needs the model in ./models (pnpm dev or pnpm sandbox --embed downloads it).
import { DISTINCT, DUPLICATES } from '../fixtures/technique-pairs.ts'
import {
  DEFAULT_EMBED_MODEL,
  TECHNIQUE_SIMILAR_MIN_COSINE,
  TECHNIQUE_SIMILAR_MIN_WORD_OVERLAP,
} from '../src/config.ts'
import { createHuggingFaceLoader } from '../src/embed/index.ts'
import { cosine } from '../src/index/index.ts'
import { log } from '../src/log.ts'
import { triggerWordOverlap } from '../src/store/technique-similarity.ts'
import { type Trigger, triggerText } from '../src/technique-trigger.ts'

const MODELS_DIR = new URL('../models', import.meta.url).pathname
const GROUPS = { duplicate: DUPLICATES, distinct: DISTINCT }

const embedder = await createHuggingFaceLoader({
  model: DEFAULT_EMBED_MODEL,
  cacheDir: MODELS_DIR,
})()

async function cosineOf(a: Trigger, b: Trigger): Promise<number> {
  const [first, second] = await embedder.embed([triggerText(a), triggerText(b)], 'passage')
  return first && second ? cosine(first, second) : 0
}

function flag(score: number, cut: number): string {
  return score >= cut ? 'flagged' : '-'
}

for (const [group, pairs] of Object.entries(GROUPS)) {
  for (const [a, b] of pairs) {
    const vector = await cosineOf(a, b)
    const words = triggerWordOverlap(a, b)
    log.info(`${group} ${a.title} | ${b.title}`, {
      cosine: `${vector.toFixed(3)} ${flag(vector, TECHNIQUE_SIMILAR_MIN_COSINE)}`,
      words: `${words.toFixed(3)} ${flag(words, TECHNIQUE_SIMILAR_MIN_WORD_OVERLAP)}`,
    })
  }
}
