import { describe, expect, it } from 'vitest'
import { triggerText, whenWithoutConnective } from './technique-trigger.ts'

describe('whenWithoutConnective', () => {
  it('drops only the opening word', () => {
    expect(whenWithoutConnective('before writing before lunch')).toBe('writing before lunch')
    expect(whenWithoutConnective('outlining a plan')).toBe('outlining a plan')
  })
})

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
