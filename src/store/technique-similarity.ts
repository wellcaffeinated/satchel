// Finding techniques that may cover the same tasks as one being saved. Two techniques are
// compared by their triggers (title and `when`), not their steps: a duplicate is a second
// technique for the same tasks, whatever its steps say. See docs/design.md "Techniques".
import { cosine } from '../index/index.ts'
import type { TechniqueSummary } from '../types.ts'

// Every `when` starts alike ("before ..."); left in, that shared opening pulls every pair's
// score up together.
const LEADING_CONNECTIVE = /^\s*(before|when|whenever|while|after)\s+/i
const WORD = /[\p{L}\p{N}]+/gu
const WORD_MIN_LENGTH = 3
// Words that say nothing about which task a trigger is for.
const FILLER_WORDS = new Set([
  'and',
  'any',
  'anything',
  'for',
  'from',
  'into',
  'something',
  'the',
  'with',
  'when',
  'before',
])
// A light stem, so "outline", "outlines" and "outlining" meet: one common ending off a word
// that keeps at least four letters.
const COMMON_ENDING = /(?<=[a-z]{4})(ing|ed|es|s|e)$/

export type Trigger = Pick<TechniqueSummary, 'title' | 'when'>

/** What a technique is compared by: its title, then its `when` without the opening word. */
export function triggerText(trigger: Trigger): string {
  return `${trigger.title}: ${trigger.when.replace(LEADING_CONNECTIVE, '')}`
}

/** The words of a trigger that name its task, lowercased and lightly stemmed. */
function triggerWords(trigger: Trigger): Set<string> {
  const words = triggerText(trigger).toLowerCase().match(WORD) ?? []
  return new Set(
    words
      .filter((word) => word.length >= WORD_MIN_LENGTH && !FILLER_WORDS.has(word))
      .map((word) => word.replace(COMMON_ENDING, '')),
  )
}

/** Shared task words over all task words of the two triggers (Jaccard). */
export function triggerWordOverlap(a: Trigger, b: Trigger): number {
  const first = triggerWords(a)
  const second = triggerWords(b)
  const shared = [...first].filter((word) => second.has(word)).length
  const total = new Set([...first, ...second]).size
  return total === 0 ? 0 : shared / total
}

/**
 * The techniques whose score against the candidate reaches `minScore`, closest first, at most
 * `limit`. `scores[i]` is the score of `others[i]`.
 */
export function closestTechniques<T extends TechniqueSummary>(options: {
  others: T[]
  scores: number[]
  minScore: number
  limit: number
}): T[] {
  return options.others
    .map((technique, position) => ({ technique, score: options.scores[position] ?? 0 }))
    .filter((entry) => entry.score >= options.minScore)
    .sort((x, y) => y.score - x.score || x.technique.id.localeCompare(y.technique.id))
    .slice(0, options.limit)
    .map((entry) => entry.technique)
}

/** Cosine of the candidate's vector against each other technique's, in order. */
export function vectorScores(candidate: Float32Array, others: Float32Array[]): number[] {
  return others.map((vector) => cosine(candidate, vector))
}
