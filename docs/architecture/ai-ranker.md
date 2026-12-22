# AI ranker

`AIRanker` looks up sourced facts for each movement, then asks a hosted Claude model to pick the noteworthy ones. The model decides what is rare, using those facts and its own knowledge. No model is trained.

```text
movements
  → MovementRetriever: exact lookups in knowledge/atl-knowledge-v1.json
  → one request: every movement, the evidence found for it, prompts/v4.ts
  → structured JSON: tier, score, reasons with evidence IDs or a note
  → validation
  → RankedMovement[] (movements that were not picked are ROUTINE)
```

## What the tiers mean

- **SPOTLIGHT**: the best of the window.
- **INTERESTING**: worth noticing, but below SPOTLIGHT.

The code always applies the owner's rules, whatever the model answers:

| Movement | Lowest tier |
| --- | --- |
| Delta aircraft in a listed special livery | SPOTLIGHT |
| Foreign airline's widebody, even a daily one | SPOTLIGHT |
| Type and operator both missing from our ATL lists, such as a Dornier 328JET | SPOTLIGHT |
| Foreign airline's smaller aircraft | INTERESTING |
| US airline's widebody | INTERESTING |

An operator that is not in our list counts as foreign when the aircraft is not on the US register.

A flight that the model left out but a rule covers is added with the lowest score in its tier.

## Rules the code enforces

- The model picks reasons from a fixed list. The app writes the labels.
- A sourced reason counts only if every evidence ID it cites was attached to that movement, and one of them supports that reason code.
- A reason from the model's own knowledge must state the fact in a note. It has `basis: "model"`, and the app shows it as "Claude's own knowledge, not checked". It can be wrong.
- A pick without a valid reason is dropped.
- Outside those rules, "foreign airline" or "widebody" alone is not enough for SPOTLIGHT.

## Cost

Before each call the ranker works out the most it could cost, including one retry, and writes that amount to a monthly spend file. The actual cost replaces it when the call returns. If the run or monthly limit would be exceeded, no call is made. A call that times out or fails on the server keeps its full reservation, so the file can overstate spending but not understate it.

Identical requests are answered from a file cache. The spend file and the cache are in `datasets/ai-ranker/`, beside the saved probe runs.

The limits are per machine. For an account-wide limit, also set one in the Claude Console.

## Fallback

On any failure the ranker returns the `LegacyRuleRanker` result and sets `metadata.fallbackReason`. The page shows a notice.

## Knowledge base

Every record names its sources and their dates. Known gaps:

- It has no history for individual aircraft, so it cannot say how often a given registration visits ATL. One saved window is far too little to work that out.
- The special livery list is not complete, and some entries come from a single source.
- The cargo operator list is short. An unlisted operator means "not in our list", not "rare".
- Delta frequencies come from the December 2026 schedule. Other airlines' frequencies were checked in summer 2026.

The v0.1 catalog's registration, livery and local frequency values are unverified prototype fixtures. The AI ranker uses them only for mock movements.

## Try it on a saved run

From `apps/web`:

```sh
pnpm rank:saved -- <run-directory> --dry-run   # prints the request and its maximum cost
pnpm rank:saved -- <run-directory>             # at most one paid model call, then rules and AI side by side
pnpm rank:saved -- --mock                      # the same, on the sample flights
pnpm rank:saved -- <run-directory> --csv out.csv  # also saves every flight with its result
```

Neither command calls FlightAware.
