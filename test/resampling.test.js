import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { validateInput, requestFor, previewInput, resampleSeries, resamplingPlan, hash, POLICY_HASH, LIMITS } from '../src/model.js';
import { CONFIG, id } from '../src/mock.js';
const example = JSON.parse(await readFile(new URL('../examples/series.json', import.meta.url), 'utf8'));
const fixture = () => structuredClone(example);
const value = (numerator, denominator = '1') => ({ numerator: String(numerator), denominator });

test('linear fixture preserves exact samples, reduces fractions, and marks exterior ticks', () => {
  const input = fixture(), analysis = resampleSeries(input, 'linear');
  assert.deepEqual(analysis.counts, { observed: 3, interpolated: 7, held: 0, missing: 2 });
  assert.deepEqual(analysis.rows.map(row => row.value), [null, value(0), value(10, '3'), value(20, '3'), value(10), value(8), value(6), value(4), value(2), value(0), value(-2), null]);
  assert.deepEqual(analysis.rows[2].source, { leftIndex: 0, rightIndex: 1, leftTime: 0, rightTime: 3 });
  assert.equal(analysis.rows[2].gap, 3); assert.equal(analysis.rows[0].reason, 'outside_support'); assert.equal(analysis.rows.at(-1).source, null);
  assert.equal(analysis.sourceHash, hash(input)); assert.equal(analysis.samplesHash, hash(input.samples)); assert.equal(analysis.policyHash, POLICY_HASH); assert.equal(analysis.sourceChanged, false);
});
test('hold uses age rather than full bracket span and includes the gap boundary', () => {
  const input = fixture(), held = resampleSeries(input, 'hold');
  assert.equal(held.rows[7].time, 6); assert.equal(held.rows[7].gap, 3); assert.deepEqual(held.rows[7].value, value(10));
  assert.equal(held.rows[8].reason, 'gap_limit'); assert.equal(held.rows[8].gap, 4); assert.equal(held.rows[8].value, null);
  assert.deepEqual(held.rows[7].source, { leftIndex: 1, rightIndex: 2, leftTime: 3, rightTime: 9 });
  input.profiles = [{ id: 'linear', label: 'Linear', reference: 'Fixture', method: 'linear', maxGap: 3 }];
  const linear = resampleSeries(input, 'linear'); assert.equal(linear.rows[5].reason, 'gap_limit'); assert.equal(linear.rows[5].gap, 6);
  assert.deepEqual(linear.rows[3].value, value(20, '3'));
});
test('zero gap retains every exact sample and withholds all interior reconstruction', () => {
  const input = fixture();
  for (const method of ['linear', 'hold']) {
    input.profiles = [{ id: 'exact', label: 'Exact', reference: 'Fixture', method, maxGap: 0 }];
    const result = resampleSeries(input, 'exact');
    assert.deepEqual(result.counts, { observed: 3, interpolated: 0, held: 0, missing: 9 });
    for (const row of result.rows.filter(row => row.status === 'observed')) { assert.equal(row.gap, 0); assert.equal(row.source.leftIndex, row.source.rightIndex); assert.equal(row.reason, null); }
  }
});
test('single samples and full-gap policies never extrapolate beyond closed support', () => {
  const input = fixture(); input.samples = [{ time: -2, value: -17 }]; input.grid = { start: -3, step: 1, count: 3 };
  input.profiles = [{ id: 'hold', label: 'Hold', reference: 'Fixture', method: 'hold', maxGap: LIMITS.gap }];
  assert.deepEqual(resampleSeries(input, 'hold').rows.map(row => [row.status, row.value, row.reason]), [['missing', null, 'outside_support'], ['observed', value(-17), null], ['missing', null, 'outside_support']]);
});
test('negative slopes and extreme magnitudes remain exact without floating-point products', () => {
  const input = fixture(); input.samples = [{ time: -1000000000, value: 1000000000 }, { time: 999999999, value: -1000000000 }];
  input.grid = { start: 0, step: 1, count: 1 }; input.profiles = [{ id: 'linear', label: 'Linear', reference: 'Fixture', method: 'linear', maxGap: 1999999999 }];
  assert.deepEqual(resampleSeries(input, 'linear').rows[0].value, value(-1000000000, '1999999999'));
});
test('independent line-equation oracle checks 5940 grid outcomes across policies and gaps', () => {
  let checked = 0;
  for (const leftTime of [-4, 0]) for (const width of [1, 2, 3, 5, 7]) for (const a of [-3, 0, 2]) for (const b of [-2, 0, 4]) {
    for (const method of ['linear', 'hold']) for (const maxGap of [0, 1, 2, 4, 7]) {
      const input = fixture(), rightTime = leftTime + width;
      input.samples = [{ time: leftTime, value: a }, { time: rightTime, value: b }];
      input.grid = { start: leftTime - 1, step: 1, count: width + 3 };
      input.profiles = [{ id: 'test', label: 'Test', reference: 'Fixture', method, maxGap }];
      const rows = resampleSeries(input, 'test').rows;
      for (const row of rows) {
        checked++;
        if (row.time < leftTime || row.time > rightTime) { assert.equal(row.reason, 'outside_support'); assert.equal(row.value, null); continue; }
        if (row.time === leftTime || row.time === rightTime) { assert.equal(row.status, 'observed'); assert.deepEqual(row.value, value(row.time === leftTime ? a : b)); continue; }
        const allowed = method === 'hold' ? row.time - leftTime <= maxGap : width <= maxGap;
        if (!allowed) { assert.equal(row.reason, 'gap_limit'); assert.equal(row.value, null); continue; }
        const n = BigInt(row.value.numerator), d = BigInt(row.value.denominator);
        // Independent slope/intercept identity; does not use the implementation's weighted-sum formula.
        const expectedNumerator = method === 'hold' ? a : (b - a) * row.time + a * rightTime - b * leftTime;
        const expectedDenominator = method === 'hold' ? 1 : width;
        assert.equal(n * BigInt(expectedDenominator), BigInt(expectedNumerator) * d);
        assert.equal(row.status, method === 'hold' ? 'held' : 'interpolated'); assert.ok(d > 0n);
        for (let factor = 2n; factor <= d; factor++) assert.ok(n % factor !== 0n || d % factor !== 0n);
      }
    }
  }
  assert.equal(checked, 5940);
});
test('cursor advances across adjacent brackets rather than connecting nonadjacent samples', () => {
  const input = fixture(); input.samples = [{ time: -5, value: 6 }, { time: -1, value: -2 }, { time: 2, value: 10 }, { time: 8, value: 4 }]; input.grid = { start: -5, step: 2, count: 7 };
  const result = resampleSeries(input, 'linear');
  assert.deepEqual(result.rows.map(row => row.value), [value(6), value(2), value(-2), value(6), value(9), value(7), value(5)]);
  assert.deepEqual(result.rows.map(row => row.source.leftIndex), [0, 0, 1, 1, 2, 2, 2]);
});
test('schema rejects malformed or duplicate timestamps and noninteger values', () => {
  for (const bad of [NaN, Infinity, -Infinity, 0.5, '1', null, -0, 1000000001, -1000000001]) {
    for (const field of ['time', 'value']) { const input = fixture(); input.samples[0][field] = bad; assert.throws(() => validateInput(input)); }
  }
  for (const samples of [[], [{ time: 1, value: 0 }, { time: 1, value: 2 }], [{ time: 2, value: 0 }, { time: 1, value: 2 }], new Array(1), Array.from({ length: 257 }, (_, time) => ({ time, value: 0 }))]) {
    const input = fixture(); input.samples = samples; assert.throws(() => validateInput(input));
  }
  const input = fixture(); input.samples[0].extra = true; assert.throws(() => validateInput(input));
});
test('grid rejects excessive output, overflowed support, zero or fractional steps and unknown fields', () => {
  for (const grid of [{ start: 0, step: 0, count: 1 }, { start: 0, step: -1, count: 1 }, { start: 0, step: 0.5, count: 1 }, { start: 0, step: 1, count: 0 }, { start: 0, step: 1, count: 1025 }, { start: 1000000000, step: 1, count: 2 }, { start: -1000000001, step: 1, count: 1 }, { start: -0, step: 1, count: 1 }, { start: 0, step: 1, count: 1, end: 2 }]) {
    const input = fixture(); input.grid = grid; assert.throws(() => validateInput(input));
  }
});
test('profile count, ambiguity, method, bounds, identifiers and labels fail closed', () => {
  for (const mutate of [p => p.id = 'unknown', p => p.id = 'constructor', p => p.id = 'prototype', p => p.id = '__proto__', p => p.id = 'x'.repeat(13), p => p.label = 'Unknown', p => p.label = 'Bad\nlabel', p => p.reference = '', p => p.method = 'spline', p => p.maxGap = -1, p => p.maxGap = -0, p => p.maxGap = 2000000001, p => p.maxGap = 1.5, p => p.extra = true]) {
    const input = fixture(); mutate(input.profiles[0]); assert.throws(() => validateInput(input));
  }
  for (const field of ['id', 'label']) { const input = fixture(); input.profiles[1][field] = input.profiles[0][field]; assert.throws(() => validateInput(input)); }
  const duplicate = fixture(); duplicate.profiles[1].method = 'linear'; duplicate.profiles[1].maxGap = 6; assert.throws(() => validateInput(duplicate));
  for (const profiles of [[], new Array(1), Array(4).fill(fixture().profiles[0])]) { const input = fixture(); input.profiles = profiles; assert.throws(() => validateInput(input)); }
});
test('metadata, unit labels and total Question budget are validated before dispatch', () => {
  for (const field of ['seriesId', 'title', 'context', 'timeUnit', 'valueUnit']) {
    const input = fixture(); input[field] += '\n'; assert.throws(() => validateInput(input));
    input[field] = '\ud800'; assert.throws(() => validateInput(input));
  }
  const input = fixture(); input.timeUnit = 'x'.repeat(13); assert.throws(() => validateInput(input));
  const long = fixture(); long.title = 'x'.repeat(40); long.context = 'x'.repeat(80); long.profiles.forEach(p => { p.label = p.id + 'x'.repeat(18); p.reference = 'x'.repeat(40); });
  assert.throws(() => validateInput(long), /500/);
  const extra = fixture(); extra.unknown = true; assert.throws(() => validateInput(extra));
});
test('Question carries metadata and hashes but not the source sample values or grid', () => {
  const input = fixture(); input.samples[0].value = 123456789; input.grid.start = -123456789;
  const request = requestFor(input, CONFIG, 'resampling', id(99));
  assert.ok(request.prompt.length <= 500); assert.equal(request.options.length, 4); assert.equal(request.options.at(-1).value, 'unknown');
  assert.ok(!JSON.stringify(request).includes('123456789')); assert.equal(request.data.samples_hash, hash(input.samples)); assert.equal(request.target_user_id, CONFIG.participant.id);
  assert.equal(previewInput(input, CONFIG).sourceHash, hash(input));
});
test('input and returned results are detached; Unknown and missing selections never reconstruct', () => {
  const input = fixture(), original = structuredClone(input), validated = validateInput(input), result = resampleSeries(input, 'linear');
  validated.samples[0].value = 77; result.profile.maxGap = 77; result.grid.count = 77; result.rows[0].time = 77;
  assert.deepEqual(input, original); assert.equal(resampleSeries(input, 'linear').rows.length, 12);
  assert.deepEqual(resamplingPlan(input, null), { status: 'incomplete', analysis: null }); assert.deepEqual(resamplingPlan(input, 'unknown'), { status: 'unknown', analysis: null });
  for (const bad of ['unknown', null, undefined, 'missing']) assert.throws(() => resampleSeries(input, bad));
  assert.throws(() => resamplingPlan(input, 'missing')); assert.equal(resamplingPlan(input, 'linear').status, 'complete');
});
test('maximal source and output arrays stay below the private JSON export budget', () => {
  const input = fixture(); input.samples = Array.from({ length: 256 }, (_, i) => ({ time: i * 8 - 1000000000, value: i % 2 ? -1000000000 : 1000000000 }));
  input.grid = { start: -999999999, step: 1, count: 1024 }; input.profiles = [{ id: 'linear', label: 'Linear', reference: 'Fixture', method: 'linear', maxGap: 8 }];
  const result = resampleSeries(input, 'linear'); assert.equal(result.rows.length, LIMITS.rows); assert.equal(result.counts.missing, 0); assert.ok(Buffer.byteLength(JSON.stringify({ source: input, analysis: result }, null, 2)) < 1024 * 1024);
});
