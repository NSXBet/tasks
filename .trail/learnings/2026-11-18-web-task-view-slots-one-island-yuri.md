---
title: "Web task view: slots, one island root, and the mirrored review-filter rules"
author: Yuri
date: 2026-11-18
branch: tk/tasks-do7b
cost: { minutes: 108, tokens: 661184 }
id: l-673c4359
scope: repo
status: active
src: agent
touches:
  - packages/web/src/app.html
  - packages/web/src/client/review-island.tsx
  - packages/domain/src/review-record.ts
---

## Decided
- renderTask in packages/web/src/app.html writes a fixed frame of slots (setSlot) and rewrites a slot only when its HTML changed. Reason: the Diff tab holds the review island, and a full innerHTML rewrite on every board refresh would destroy its React root; it also keeps focus in the evidence comment box.
- window.ReviewIsland has one root. The Diff tab (state.diffTabFor), the diff modal and the full diff page take turns: mounting one unmounts the others, so each mount resets state.reviewKey / state.diffTabFor to force the others to remount later.
- app.html cannot import @tasks/domain, so reviewVerdictOf / reviewQueue / reviewTally / nextToReview are mirrored between the review-filter:begin / review-filter:end markers; packages/web/test/review-filter.test.ts runs that block against the domain functions.
- A verdict is the task status (approved / rejected) written through POST /api/issue/:id; closed counts as approved in the tally so a bundle does not fall back to 'left' after tk close.

## Tried and ruled out
- Exposing the domain helpers through the island bundle: the filter would then break whenever the island fails to load.

## Watch out
- Keydown events from inside FileDiff's shadow root are retargeted to the host at document level; read e.composedPath()[0] before deciding the user is typing.
- taskUrl / diffUrl / fileUrl / evidenceUrl append ?review= through withQuery; never concatenate '?file=' onto them.
