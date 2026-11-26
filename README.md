# Series resampling with PingRoom

Turn an irregular numeric export into a fixed time grid after the series owner selects its documented reconstruction policy in PingRoom. Code applies linear interpolation or a previous-value hold, preserving exact source samples and marking unsupported grid points as missing. Use it to prepare a chart, comparison or local analysis when the source's interpolation and gap rules need confirmation.

The starter writes local JSON. It never changes the original samples or writes to a database.

## Try it offline

Choose **Use this template**, clone your copy and use Node.js 22 or newer:

```sh
npm ci
npm test
npm run demo
```

The demo applies Linear, Hold, Exact only and Unknown to a fictional bench trace. Tests and demos use published `@pingroom/sdk` **0.9.0** with local mock transports. After installation they need no credentials or network and send no live pings. Dependencies are pinned in the lockfile; `.npmrc` requests a 14-day release age where supported by npm.

## Prepare a series

```sh
cp examples/series.json series.json
cp config.example.json config.json
npm run preview
```

| Field | Contract |
| --- | --- |
| `seriesId` | 1–40 characters: lowercase letter first, then lowercase letters, digits, `_` or `-`. |
| `title`, `context` | Nonempty trimmed single lines, at most 40 and 80 UTF-16 units. Identify the series and the source documentation. |
| `timeUnit`, `valueUnit` | Nonempty trimmed single-line unit labels, at most 12 UTF-16 units each. Labels do not perform unit conversion. |
| `samples` | 1–256 objects with integer `time` and `value` in −1,000,000,000 through 1,000,000,000. Times must increase strictly; duplicates and unsorted input fail. |
| `grid` | `{start, step, count}`. Integer start in the time range, integer step 1–2,000,000,000 and count 1–1,024. Every generated tick must remain in the time range. |
| `profiles` | 1–3 documented policies, described below. |

Times are **relative ticks in one declared unit**, not date strings. Convert timestamps and units in your adapter before creating this input. The starter does not convert time zones, align clocks or combine duplicate timestamps. Negative times and values are supported. Fractions, nonfinite numbers and negative zero are rejected.

Each policy has exactly `id`, `label`, `reference`, `method` and `maxGap`. IDs use the same lowercase format as `seriesId`, at most 12 characters; `unknown`, `constructor`, `prototype` and `__proto__` are reserved. Labels are at most 24 UTF-16 units and cannot be Unknown. References are nonempty single lines of at most 40 UTF-16 units. IDs, labels and method/gap pairs must be distinct. `maxGap` is an integer from 0 through 2,000,000,000 in `timeUnit`.

| Method | Interior grid point | Gap test |
| --- | --- | --- |
| `linear` | Exact weighted value between the two adjacent samples. | Their full time span must be ≤ `maxGap`. |
| `hold` | Value of the previous sample. | Time since that sample must be ≤ `maxGap`. |

**Exact sample times always win**, including when `maxGap` is zero. Both methods operate only within the closed first-to-last sample range. They never extrapolate. A zero-gap policy therefore returns exact samples and marks every other grid point missing. The example's Exact only policy uses `linear` with `maxGap: 0`.

Preview rejects extra fields, sparse arrays, malformed Unicode and control/format characters. The input file is limited to 64 KiB and the Question to 500 UTF-16 units; shorten metadata or policy references if needed. Preview shows the exact Question without connecting.

## Connect and choose a policy

Install [PingRoom](https://pingroom.io/i), then:

```sh
npm run connect
npm run inspect
```

Approve pairing and grant a standard private room containing the series owner, with room-list and Question create/read permissions. Verify the person in the app and enter their exact member UUID and a descriptive label in `config.json`. Names alone do not establish identity.

For an existing granted connection, copy `.env.example` to `.env` and set **both** `PINGROOM_TOKEN` and `PINGROOM_ROOM`. Blank or partial pairs are rejected; credential sources cannot be mixed.

```sh
npm run preview
npm start
# After the owner answers:
npm start
npm run export
```

Each run creates at most one direct, 15-minute Question or reads the original Question once. Choices are the configured policies plus **Unknown**. PingRoom receives the series ID, title/context, policy labels, methods, gap limits, references, time unit, owner UUID and input/sample/policy hashes. Source sample times and values, the grid and value unit stay local. Keep sensitive data out of metadata and references.

Missing, Unknown, expired, cancelled, invalid or misattributed answers withhold reconstruction and export, even if the grid only contains exact source times. There is no background polling or replacement Question.

## Read the result

```sh
npm run status
npm run report
npm run export
```

These commands are local and need no credentials. `report` writes `.resampling/report.json`, including incomplete answer evidence. A verified policy choice allows `export` to write private `.resampling/samples.json`, including the original input, attributed choice, hashes, selected profile, grid, row counts and output rows.

Top-level `status: "complete"` means the owner made a verified policy selection. It does **not** mean every grid point has a value. Inspect `analysis.counts.missing` and each row's status. A fully missing grid remains a valid, explicit result after a known selection.

Every row contains:

- `time`: its integer grid tick.
- `status`: `observed`, `interpolated`, `held` or `missing`.
- `value`: reduced rational strings `{numerator, denominator}`, or null. The denominator is positive and zero is `0/1`. For example, the fixture's tick 1 is `10/3`, without decimal rounding.
- `source`: zero-based `leftIndex`/`rightIndex` and `leftTime`/`rightTime`, or null outside observed support. Exact rows identify the same sample on both sides. A held value uses only the left sample; its right bracket is context, not another value contributor.
- `gap`: zero for exact rows, full bracket span for linear, age from the left sample for hold, or null outside support.
- `reason`: null for a value, `outside_support` beyond the first/last sample, or `gap_limit` when the selected gap bound is exceeded. Gap-limited rows retain their bracket and gap.

Use BigInt or a rational library to consume the rational strings exactly. Converting them to JavaScript Number introduces your adapter's rounding policy. These reconstructed values follow the selected policy; they are not new measurements. This starter performs no anti-alias filtering, smoothing or spectral analysis and does not guarantee accurate signal reconstruction when downsampling.

## Adapt and resume

Export irregular readings from your charting, measurement or analytics tool into `series.json`. Keep a copy of the original data and the documentation that defines permitted interpolation. `resampleSeries(input, profileId)` in `src/model.js` is the pure API; the CLI additionally requires the attributed owner choice:

```js
import { resampleSeries } from './src/model.js';

const result = resampleSeries(input, 'linear');
// Consume result.rows, including explicit missing points and source brackets.
```

A source adapter and any downstream chart/database integration are your additions. No deployment or external-action adapter is included. Change application limits only with corresponding input/output limits and tests. Sessions bind all input, including metadata, profiles and grid; changing any of them requires a separate session after resolving existing uncertainty.

Real samples, configuration, credentials, state and outputs are ignored by Git. Keep `.resampling/` and `.pingroom/` private on persistent storage. Writes are atomic under a local lock; changed input, owner, room or credentials cannot reuse a session. A refused export preserves older output; consume it only after a successful export with the expected source/policy hashes and a missing-point policy your adapter accepts.

A lost creation response leaves `create_unknown` and never triggers an automatic resend:

```sh
npm run status
npm run find-id
npm run recover -- EXACT-QUESTION-UUID
```

Recover only the original Question. An empty bounded search does not prove creation failed. Resolve or revoke uncertain/expired pairing in Connected Agents before archiving its pending record. Remove a stale `.lock` only after confirming its process stopped. Keep the original input and session while resolving uncertainty.

Run commands serially. Exit codes: `0` complete selection/local result; `1` invalid setup/evidence or refused export; `2` incomplete/Unknown/failed answer; `3` ready/pending/interrupted; `4` uncertain creation. Local status/report return 0 even for incomplete states; inspect their JSON. Completed selections with missing grid points also return 0; inspect the rows before consuming them.

Tests use an independent line-equation oracle over 5,940 grid outcomes and cover exact samples, negative rational values, gap boundaries, duplicate timestamps, no extrapolation, maximum exports, provenance, recovery, pairing and real CLI subprocesses. GitHub Actions checks Node.js 22 and 24. Live phone delivery is not tested. MIT licensed.
