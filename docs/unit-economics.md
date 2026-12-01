# Unit economics

What a paid plan would have to earn to cover what each user costs, and how to find out whether the
numbers work. Live calculator: **`/admin/economics`**. Used by the payments gate in
[decision 0002](decisions/0002-payments-and-pricing.md).

**Nothing in this document is a real price.** Where an example needs numbers they are labelled
*illustrative*. Every price, fee and rate must come from your own provider price sheets.

## Two kinds of inputs

| Kind | Inputs | Where they come from |
|------|--------|----------------------|
| **Measured** | cost per paid run, cache hit share, share of spend wasted on failed runs, completed lists per active user | The run log (`generation_runs`) × unit prices in `api_cost_rates` |
| **Assumed** | price, payment fees, refunds, fixed monthly costs, conversion, how much more paying users run | You, until a real pilot replaces them |

The calculator marks every field `measured` or `assumption`, and shows measured costs as **unknown**
(not zero) until the unit prices are filled in.

## Measuring cost per run

Every run records how many paid calls it made (`api_calls`) and how long it took. Cost is
`Σ (call count × unit price)`.

| Metric | Counted as | Price it from |
|--------|-----------|---------------|
| `zhipu_chat` | LLM requests | Zhipu's current price list |
| `zhipu_vision` | vision requests (a request carries up to 20 frames) | same |
| `google_geocode` | Geocoding API requests | Google Maps Platform price list |
| `google_places` | Places API (New) Text Search requests | same: **the price tier depends on the fields requested**; we request reviews and AI summaries, which sit in a higher tier, so read the SKU that matches the field mask in `lib/google-places-enrich.ts` |
| `nominatim` | OpenStreetMap geocoding | free (usage policy applies) |
| `compute_seconds` | seconds of serverless run time | your host's price per second at the memory size you use |
| `vision_frames` | frames sent to the vision model | informational unless priced per image |

Fill the rates in the `api_cost_rates` table (one row per metric; defaults are 0). Then:

- `/admin/economics` → **Measured** shows cost per paid run, cost per **delivered** list, and waste.
- `supabase/queries/decisions.sql` (queries 4, 4b, 4c) gives the same plus the per-user distribution.

Definitions:

- **Paid run:** a live run that did real work (not a cache hit, not a refusal).
- **Cost per paid run:** total spend ÷ paid runs. Failed runs' spend is included.
- **Cost per delivered list:** total spend ÷ *completed* paid runs. This is what a list really costs you.
- **Waste:** the share of spend on runs that produced nothing. It is the cost of unreliability.
- **Cache hit share:** runs served instantly for free. It lowers the average cost per *list*.

### Known gaps in the cost model

- **Token-based pricing.** If a provider bills per token, a per-request count is only an approximation.
  Count tokens (the API returns usage) before relying on the model.
- **Free tiers and credits** are not modelled; costs will jump when they run out.
- **Database and hosting overhead** (Firestore/Supabase operations, bandwidth, fixed plans) are not in
  the per-run cost; put the fixed part in *fixed costs*.
- **Averages hide heavy users.** A few users often drive most of the spend; check the distribution
  (`decisions.sql` 4b) before pricing, and decide what a paid plan includes.

## The model

```
paid-run share            = 1 − cache hit share
cost to serve a free user = lists per user × paid-run share × cost per paid run
cost to serve a paying user = cost to serve a free user × (paying users run × more)
net revenue per payer     = price − (price × fee % + fixed fee) − (price × refund %)
contribution per payer    = net revenue − cost to serve a paying user
contribution margin       = contribution ÷ price

paying users              = active users × conversion
monthly profit            = paying × contribution − free users × cost to serve a free user − fixed costs

break-even conversion c   = (fixed ÷ active users + free-user cost)
                            ÷ (net revenue − paying-user cost + free-user cost)
```

The break-even conversion is the share of **all** active users who must pay for the whole product to
cover itself: the paying users must also fund the free users and the fixed costs. If the denominator
is zero or negative, no conversion works at that price.

### Illustrative example (made-up inputs, not real prices)

Price $5/month; fees 2.9 % + $0.30 per charge; refunds 5 %; fixed costs $25/month; 1,000 monthly active
users; 3 completed lists per user per month; 20 % cache hits; **$0.02 per paid run** (illustrative);
paying users run 2× as much; 3 % convert.

| Quantity | Result |
|----------|-------:|
| Cost to serve a free user | $0.048 |
| Cost to serve a paying user | $0.096 |
| Net revenue per payer | $4.305 |
| Contribution per payer | $4.209 (84.2 % of price) |
| Paying users | 30 |
| Monthly profit | $54.71 |
| **Break-even conversion** | **1.71 %** (≈ 17 payers) |

Same inputs at other prices: $3 → margin 78.9 %, break-even 3.02 %, profit −$0.55 at 3 % conversion;
$8 → margin 87.1 %, break-even 1.04 %, profit $137.60. The lesson of this example is the *shape*, not the
numbers: when the variable cost per user is small, fixed costs and conversion decide everything, and
break-even is a conversion rate you can compare with what people say they'd do.

## From survey to "do the numbers work"

The payments gate does not trust the survey at face value:

1. Take the "yes" share at your **target price** (say 10 %).
2. Assume only a fraction would really pay (the gate uses **30 %**, an assumption to be replaced by
   pilot data): plausible conversion = 3 %.
3. Compute break-even conversion at that price from measured costs.
4. The gate passes only if break-even ≤ plausible conversion **and** the contribution margin is ≥ 50 %.

## Pitfalls

- Treating unknown costs as zero. The calculator won't; don't do it in a spreadsheet either.
- Using the *mean* cost per user when a handful of users dominate spend.
- Forgetting failed runs: they cost money and deliver nothing (see *waste*).
- Counting only API calls and ignoring compute time, which can dominate for runs that download video.
- Ignoring taxes, payment fees on small prices (the fixed fee bites), refunds and chargebacks.
- Using the active-user count of a tiny prototype as the scale: the calculator's default (1,000) is a
  planning scale, not today's number; the fixed cost per user shrinks as that number grows.
- Letting a good-looking model replace a real-money test. The model decides whether a pilot is worth
  running; only the pilot decides whether to build.
