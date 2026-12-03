// What a technique is found and compared by: its trigger. Shared by store/ (the duplicate
// check) and index/ (the text each technique's vector is made from).
import type { TechniqueSummary } from './types.ts'

// Every `when` starts alike ("before ..."); left in, that shared opening pulls every pair's
// score up together.
const LEADING_CONNECTIVE = /^\s*(before|when|whenever|while|after)\s+/i

export type Trigger = Pick<TechniqueSummary, 'title' | 'when'>

/** A `when` line without the opening word every trigger shares. */
export function whenWithoutConnective(when: string): string {
  return when.replace(LEADING_CONNECTIVE, '')
}

/** A technique's title, then its `when` without the opening word. */
export function triggerText(trigger: Trigger): string {
  return `${trigger.title}: ${whenWithoutConnective(trigger.when)}`
}
