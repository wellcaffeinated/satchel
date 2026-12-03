import { describe, expect, it } from 'vitest'
import { DISTINCT, DUPLICATES } from '../../fixtures/technique-pairs.ts'
import { TECHNIQUE_SIMILAR_MIN_WORD_OVERLAP } from '../config.ts'
import type { TechniqueSummary } from '../types.ts'
import { closestTechniques, triggerText, triggerWordOverlap } from './technique-similarity.ts'

const title = (pair: readonly [{ title: string }, { title: string }]) =>
  `${pair[0].title} | ${pair[1].title}`
const flagged = (pair: (typeof DUPLICATES)[number]) =>
  triggerWordOverlap(pair[0], pair[1]) >= TECHNIQUE_SIMILAR_MIN_WORD_OVERLAP

describe('triggerText', () => {
  it('puts the title first and drops the opening word every trigger shares', () => {
    expect(triggerText({ title: 'Outlining', when: 'before outlining a plan' })).toBe(
      'Outlining: outlining a plan',
    )
    expect(triggerText({ title: 'Deploys', when: 'Whenever  deploying' })).toBe(
      'Deploys: deploying',
    )
  })
})

describe('triggerWordOverlap, the fallback without embeddings', () => {
  it('meets word forms and ignores filler', () => {
    const score = triggerWordOverlap(
      { title: 'Outlines', when: 'before outlining anything' },
      { title: 'Outline', when: 'when writing an outline' },
    )
    expect(score).toBeCloseTo(1 / 2)
  })

  it('flags the duplicates worded alike', () => {
    const alike = DUPLICATES.filter(flagged).map(title)
    expect(alike).toEqual([
      'Commit messages | Writing a commit',
      'Releasing a new version | Publishing',
      'Bug reports | Filing issues',
    ])
  })

  // Paraphrases that share no task words ("New machine setup" and "Configuring a computer")
  // need the embedding model; this fallback cannot see them.
  it('flags only one look-alike for different tasks, for the agent to judge', () => {
    expect(DISTINCT.filter(flagged).map(title)).toEqual([
      'New machine setup | New repository setup',
    ])
  })
})

describe('closestTechniques', () => {
  const technique = (id: string): TechniqueSummary => ({
    id,
    title: id,
    when: 'before x',
    origin: 'stated',
    scope: 'global',
    created: '2026-12-03T00:00:00Z',
    updated: '2026-12-03T00:00:00Z',
    source: 'test',
  })

  it('keeps those at or over the cut, closest first, at most the limit', () => {
    const others = ['t_a', 't_b', 't_c', 't_d'].map(technique)
    const closest = closestTechniques({
      others,
      scores: [0.79, 0.5, 0.95, 0.8],
      minScore: 0.79,
      limit: 2,
    })
    expect(closest.map((t) => t.id)).toEqual(['t_c', 't_d'])
  })
})
