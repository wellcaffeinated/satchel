---
id: t_fixturaa
title: Releasing a new version
when: before cutting a release, tagging a version or publishing a package
origin: stated
scope: global
created: 2026-11-15T09:00:00Z
updated: 2026-11-15T09:00:00Z
source: claude-code
---
1. Check that main is green: tests, lint and typecheck.
2. Write the changelog entry from the commits since the last tag, grouped by type.
3. Bump the version in one commit, `chore(release): vX.Y.Z`.
4. Tag `vX.Y.Z` and push the tag; CI publishes from tags only.
5. Ask before pushing: never push or publish without the user saying so.
