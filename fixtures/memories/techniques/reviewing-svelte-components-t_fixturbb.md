---
id: t_fixturbb
title: Reviewing Svelte components
when: before reviewing or refactoring a Svelte component
origin: inferred
scope: global
tags: [ svelte ]
created: 2026-11-20T09:00:00Z
updated: 2026-11-20T09:00:00Z
source: claude-code
---
1. Read the component's props and events first, then its markup.
2. Look for state copied between `$state` variables: derive it with `$derived` instead.
3. Check that every `$effect` has a reason a `$derived` could not serve.
