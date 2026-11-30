# Memory Systems Challenge entry

A memory retrieval system for the make.fun Memory Systems Challenge
(beat the memeval baselines). One file: `main.ts` (Node.js 22, standard
library only, no network, deterministic).

## How it works

1. **Eligibility filter (the gold rule).** An event can be evidence only
   when it belongs to the asking user, is not superseded or archived, is
   not resolved, is not an open question, is not pinned, its scope is not
   `user:universal`, and its scope shares a domain with the query's scope
   (events without a scope belong to every scope).
2. **Lexical ranking.** Eligible events are scored with an IDF-weighted
   match over content, `canonical_name`, and `aliases`, with stemming and
   fuzzy matching (prefix and one-edit, including transpositions) for
   typos and abbreviations such as `k8s` or `moongoose`.
3. **Empty result.** When the best score is below the threshold (lower
   when very few events are eligible), the answer is `[]`. A blank query
   also returns `[]`. A narrow relocation fallback answers "which city"
   style questions from "moved to X" statements when nothing else matches.

## Protocol

The program reads one case from `/input/<id>.in`
(`{"events": [...], "request": {...}}`, honoring `MAKEFUN_INPUT_DIR` /
`MAKEFUN_OUTPUT_DIR` when set) and writes a JSON array of up to
`request.budget.top_k` event ids, best first, to `/output/<id>.out`.

## Local grade

Dev examples: 74/77 passed, 96/100 points under
`makefun grade-local --driver process`, reproduced byte for byte on
regrade. Compressed size: about 1.7 KB.
