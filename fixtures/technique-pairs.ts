// Technique triggers for checking the duplicate warning: pairs that are the same tasks in
// other words, and pairs that look alike but are different tasks. `pnpm technique-pairs`
// scores them with the real embedding model; src/config.ts records the result.
import type { Trigger } from '../src/store/technique-similarity.ts'
export const DUPLICATES: [Trigger, Trigger][] = [
  [
    { title: 'Outlining', when: 'before outlining anything: a document, a plan, a talk' },
    {
      title: 'Writing outlines',
      when: 'before writing an outline for a doc, a plan or a presentation',
    },
  ],
  [
    { title: 'Commit messages', when: 'before writing a commit message' },
    { title: 'Writing a commit', when: 'before committing, when composing the commit message' },
  ],
  [
    {
      title: 'Releasing a new version',
      when: 'before cutting a release, tagging a version or publishing a package',
    },
    { title: 'Publishing', when: 'before releasing a new version of a package' },
  ],
  [
    { title: 'Code review', when: 'before reviewing a pull request' },
    { title: 'Reviewing PRs', when: 'before doing a code review of a PR' },
  ],
  [
    { title: 'Bug reports', when: 'before writing a bug report or filing an issue' },
    { title: 'Filing issues', when: 'before opening a GitHub issue for a bug' },
  ],
  [
    { title: 'New machine setup', when: 'before setting up a new machine' },
    { title: 'Configuring a computer', when: 'before configuring a freshly installed computer' },
  ],
  [
    { title: 'Meeting notes', when: 'before writing up notes from a meeting' },
    { title: 'Meeting summaries', when: 'before summarising a meeting for the team' },
  ],
  [
    { title: 'Apartment viewings', when: 'before judging or recommending a rental apartment' },
    { title: 'Rental listings', when: 'before evaluating a rental listing for the user' },
  ],
]
export const DISTINCT: [Trigger, Trigger][] = [
  [
    { title: 'Commit messages', when: 'before writing a commit message' },
    { title: 'PR descriptions', when: 'before writing a pull request description' },
  ],
  [
    { title: 'Outlining', when: 'before outlining a document' },
    { title: 'Proofreading', when: 'before proofreading a document' },
  ],
  [
    { title: 'Releasing', when: 'before cutting a release' },
    { title: 'Branching', when: 'before cutting a new git branch' },
  ],
  [
    { title: 'Code review', when: 'before reviewing a pull request' },
    { title: 'Apartment review', when: 'before reviewing a rental apartment listing' },
  ],
  [
    { title: 'Blog posts', when: 'before writing a blog post' },
    { title: 'Unit tests', when: 'before writing a unit test' },
  ],
  [
    { title: 'Trip planning', when: 'before planning a trip' },
    { title: 'Sprint planning', when: 'before planning a sprint' },
  ],
  [
    { title: 'New machine setup', when: 'before setting up a new machine' },
    { title: 'New repository setup', when: 'before setting up a new repository' },
  ],
  [
    { title: 'Debugging tests', when: 'before debugging a failing test' },
    { title: 'Test first', when: 'before writing a failing test first, test-driven' },
  ],
  [
    { title: 'Release notes', when: 'before writing release notes' },
    {
      title: 'Releasing',
      when: 'before cutting a release, tagging a version or publishing a package',
    },
  ],
  [
    { title: 'Outlining', when: 'before outlining anything: a document, a plan, a talk' },
    { title: 'Slide decks', when: 'before building the slides for a talk' },
  ],
]
