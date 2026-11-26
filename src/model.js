import { createHash } from 'node:crypto';

export const TTL = 900;
export const CLOCK_SKEW_MS = 60000;
export const TOKEN = /^[^\s\x00-\x1f\x7f]{1,8192}(?![\s\S])/;
export const ROOM = /^[A-Z0-9]{12}$(?![\s\S])/;
export const isId = (value) => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$(?![\s\S])/.test(value);
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const keys = (value, expected) => {
  if (!record(value)) return false;
  const actual = Object.keys(value).sort(), wanted = [...expected].sort();
  return actual.length === wanted.length && actual.every((key, index) => key === wanted[index]);
};
const word = (value) => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,39}$(?![\s\S])/.test(value);
const line = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max && value.isWellFormed()
  && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value) && value.trim() === value;
const canonical = (value) => Array.isArray(value) ? value.map(canonical) : record(value) ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])])) : value;
export const hash = (value) => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');

export function iso(raw) {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|\+00:00)$(?![\s\S])/.test(raw)) throw new Error('Expected a UTC timestamp.');
  const time = Date.parse(raw);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 19) !== raw.slice(0, 19)) throw new Error('Invalid UTC timestamp.');
  return new Date(time).toISOString();
}



export const LIMITS = Object.freeze({ samples: 256, rows: 1024, magnitude: 1000000000, gap: 2000000000 });
export const POLICY = Object.freeze({ name: 'bounded-series-resampling-v1', bounds: LIMITS,
  time: 'strictly increasing integer relative ticks; a shared caller-declared time unit',
  values: 'integer source values; reduced exact rational output strings with positive denominator',
  support: 'closed first-to-last sample range; no extrapolation; exact samples always win',
  linear: 'adjacent samples only; their full time span must be at most maxGap',
  hold: 'previous sample only; its age at the grid time must be at most maxGap',
  missing: 'outside_support or gap_limit; missing rows remain explicit and are never filled',
  selection: 'one named owner selects a documented policy; Unknown withholds reconstruction',
  excluded: 'anti-alias filtering, smoothing, inferred clock calibration and physical-truth claims' });
export const POLICY_HASH = hash(POLICY);
const integer = (value, min, max) => Number.isSafeInteger(value) && !Object.is(value, -0) && value >= min && value <= max;
const dense = array => Array.isArray(array) && Array.from({ length: array.length }, (_, i) => Object.hasOwn(array, i)).every(Boolean);
const promptFor = input => `${input.title}\n${input.context}\nChoose the documented policy for ${input.seriesId}.\n${input.profiles.map(p => `${p.label}: ${p.method}, maxGap ${p.maxGap} ${input.timeUnit}; ${p.reference}`).join('\n')}\nLinear limits bracket span; hold limits age. Exact samples win; no extrapolation. Unknown if unverified. Values stay local.`;
export function validateInput(input) {
  if (!keys(input, ['seriesId', 'title', 'context', 'timeUnit', 'valueUnit', 'samples', 'grid', 'profiles']) || !word(input.seriesId)
    || !line(input.title, 40) || !line(input.context, 80) || !line(input.timeUnit, 12) || !line(input.valueUnit, 12)
    || !dense(input.samples) || input.samples.length < 1 || input.samples.length > LIMITS.samples) throw new Error('Supply series metadata and one to 256 ordered integer samples.');
  const samples = input.samples.map((sample, index) => {
    if (!keys(sample, ['time', 'value']) || !integer(sample.time, -LIMITS.magnitude, LIMITS.magnitude)
      || !integer(sample.value, -LIMITS.magnitude, LIMITS.magnitude)
      || index > 0 && sample.time <= input.samples[index - 1].time) throw new Error('Sample times and values must be bounded integers; times must increase strictly.');
    return { time: sample.time, value: sample.value };
  });
  const grid = input.grid;
  if (!keys(grid, ['start', 'step', 'count']) || !integer(grid.start, -LIMITS.magnitude, LIMITS.magnitude)
    || !integer(grid.step, 1, LIMITS.gap) || !integer(grid.count, 1, LIMITS.rows)
    || !integer(grid.start + (grid.count - 1) * grid.step, -LIMITS.magnitude, LIMITS.magnitude)) throw new Error('Grid requires a bounded integer start, positive step and one to 1024 bounded ticks.');
  if (!dense(input.profiles) || input.profiles.length < 1 || input.profiles.length > 3) throw new Error('Supply one to three documented policies.');
  const ids = new Set(), labels = new Set(), methods = new Set();
  const profiles = input.profiles.map(profile => {
    if (!keys(profile, ['id', 'label', 'reference', 'method', 'maxGap']) || !word(profile.id) || profile.id.length > 12
      || ['unknown', 'constructor', 'prototype', '__proto__'].includes(profile.id) || ids.has(profile.id)
      || !line(profile.label, 24) || profile.label.toLowerCase() === 'unknown' || labels.has(profile.label)
      || !line(profile.reference, 40) || !['linear', 'hold'].includes(profile.method) || !integer(profile.maxGap, 0, LIMITS.gap)
      || methods.has(`${profile.method}:${profile.maxGap}`)) throw new Error('Policies require distinct IDs, labels and method/gap pairs, a documented reference, and a bounded nonnegative gap.');
    ids.add(profile.id); labels.add(profile.label); methods.add(`${profile.method}:${profile.maxGap}`);
    return { id: profile.id, label: profile.label, reference: profile.reference, method: profile.method, maxGap: profile.maxGap };
  });
  const result = { seriesId: input.seriesId, title: input.title, context: input.context, timeUnit: input.timeUnit, valueUnit: input.valueUnit,
    samples, grid: { ...grid }, profiles };
  if (promptFor(result).length > 500) throw new Error('Resampling Question exceeds 500 UTF-16 units; shorten metadata and policy references.');
  return result;
}
export function validateConfig(config) {
  if (!keys(config, ['participant']) || !keys(config.participant, ['id', 'label']) || !isId(config.participant.id) || !line(config.participant.label, 60)) throw new Error('Config requires an exact series owner UUID and label.');
  return structuredClone(config);
}
export const itemsFor = input => { validateInput(input); return [{ id: 'resampling' }]; };
export function requestFor(rawInput, config, itemId, attemptId) {
  const input = validateInput(rawInput); validateConfig(config);
  if (itemId !== 'resampling' || !isId(attemptId)) throw new Error('Invalid resampling selection or attempt.');
  const key = `resampling-${attemptId}`;
  return { prompt: promptFor(input), context: `To ${config.participant.id}`,
    options: [...input.profiles.map(profile => ({ value: profile.id, label: profile.label, style: 'default' })), { value: 'unknown', label: 'Unknown', style: 'default' }],
    responder_scope: 'direct', target_user_id: config.participant.id, ttl: TTL, correlation_id: key,
    data: { input_hash: hash(input), samples_hash: hash(input.samples), policy_hash: POLICY_HASH, item_id: itemId, attempt_id: attemptId }, idempotencyKey: key };
}
export function previewInput(rawInput, config) {
  const input = validateInput(rawInput), request = requestFor(input, config, 'resampling', '01990000-0000-7000-8000-000000000001');
  const { correlation_id, idempotencyKey, data, ...question } = request;
  return { source: input, sourceHash: hash(input), policy: POLICY, policyHash: POLICY_HASH, question,
    note: 'Attempt UUID, correlation ID and input/sample/policy hashes are added when the session creates its Question.' };
}
function rational(numerator, denominator = 1n) {
  let a = numerator < 0n ? -numerator : numerator, b = denominator;
  while (b !== 0n) [a, b] = [b, a % b];
  return { numerator: String(numerator / a), denominator: String(denominator / a) };
}
export function resampleSeries(rawInput, profileId) {
  const input = validateInput(rawInput), profile = input.profiles.find(p => p.id === profileId);
  if (!profile) throw new Error('Choose a documented policy before reconstructing the series.');
  const rows = [], counts = { observed: 0, interpolated: 0, held: 0, missing: 0 }, samples = input.samples;
  let cursor = 0;
  for (let index = 0; index < input.grid.count; index++) {
    const time = input.grid.start + index * input.grid.step;
    let row = { time, status: 'missing', value: null, source: null, reason: 'outside_support', gap: null };
    if (time >= samples[0].time && time <= samples.at(-1).time) {
      while (cursor + 1 < samples.length && samples[cursor + 1].time <= time) cursor++;
      const left = samples[cursor], exact = time === left.time, rightIndex = exact ? cursor : cursor + 1, right = samples[rightIndex];
      const source = { leftIndex: cursor, rightIndex, leftTime: left.time, rightTime: right.time };
      const gap = exact ? 0 : profile.method === 'linear' ? right.time - left.time : time - left.time;
      row = { ...row, source, gap, reason: 'gap_limit' };
      if (exact) row = { ...row, status: 'observed', value: rational(BigInt(left.value)), reason: null };
      else if (gap <= profile.maxGap) {
        const value = profile.method === 'hold' ? rational(BigInt(left.value))
          : rational(BigInt(left.value) * BigInt(right.time - time) + BigInt(right.value) * BigInt(time - left.time), BigInt(right.time - left.time));
        row = { ...row, status: profile.method === 'hold' ? 'held' : 'interpolated', value, reason: null };
      }
    }
    counts[row.status]++; rows.push(row);
  }
  return { profile, grid: input.grid, timeUnit: input.timeUnit, valueUnit: input.valueUnit, counts, rows,
    sourceHash: hash(input), samplesHash: hash(samples), policyHash: POLICY_HASH, sourceChanged: false };
}
export function resamplingPlan(rawInput, choice) {
  const input = validateInput(rawInput);
  if (choice !== null && choice !== 'unknown' && !input.profiles.some(p => p.id === choice)) throw new Error('Supply a documented policy, Unknown or a missing selection.');
  return { status: choice === null ? 'incomplete' : choice === 'unknown' ? 'unknown' : 'complete', analysis: choice === null || choice === 'unknown' ? null : resampleSeries(input, choice) };
}

export function validateState(state, rawInput) {
  const input = validateInput(rawInput);
  if (!keys(state, ['version', 'inputHash', 'config', 'room', 'credentialHash', 'startedAt', 'attempts']) || state.version !== 1
    || state.inputHash !== hash(input) || typeof state.room !== 'string' || !ROOM.test(state.room)
    || typeof state.credentialHash !== 'string' || !/^[0-9a-f]{64}$(?![\s\S])/.test(state.credentialHash)
    || !Array.isArray(state.attempts) || state.attempts.length > itemsFor(input).length || iso(state.startedAt) !== state.startedAt) throw new Error('Invalid state or changed series. Restore the original input and configuration.');
  validateConfig(state.config);
  const items = itemsFor(input), ids = new Set(), questionIds = new Set(); let previous = state.startedAt, askerId;
  for (const [index, attempt] of state.attempts.entries()) {
    if (!keys(attempt, ['id', 'itemId', 'createdAt', 'request', 'questionId', 'status', 'observation']) || !isId(attempt.id) || ids.has(attempt.id)
      || attempt.itemId !== items[index].id || iso(attempt.createdAt) !== attempt.createdAt || attempt.createdAt < previous
      || hash(attempt.request) !== hash(requestFor(input, state.config, attempt.itemId, attempt.id))
      || !['creating', 'pending', 'answered', 'expired', 'cancelled', 'invalid_answer'].includes(attempt.status)) throw new Error('Invalid saved resampling selection or order.');
    ids.add(attempt.id); previous = attempt.createdAt;
    if (attempt.status === 'creating') {
      if (attempt.questionId !== null || attempt.observation !== null) throw new Error('Invalid uncertain creation state.');
    } else {
      if (!isId(attempt.questionId) || questionIds.has(attempt.questionId)) throw new Error('Invalid or repeated Question ID.');
      questionIds.add(attempt.questionId); validateObservation(attempt.observation, attempt.status, attempt.request);
      if (attempt.observation.checkedAt < attempt.createdAt) throw new Error('Observation predates its saved creation intent.');
      previous = attempt.observation.checkedAt;
      if (Date.parse(attempt.observation.createdAt) < Date.parse(attempt.createdAt) - CLOCK_SKEW_MS) throw new Error('Question predates its saved creation intent.');
      if (askerId !== undefined && attempt.observation.askerId !== askerId) throw new Error('Questions belong to different asking registrations.');
      askerId = attempt.observation.askerId;
    }
    if (['creating', 'pending'].includes(attempt.status) && index !== state.attempts.length - 1) throw new Error('Only the last confirmation may have an active Question.');
  }
  return state;
}




export function report(state, rawInput) {
  const input = validateInput(rawInput); validateState(state, input);
  const attempt = state.attempts[0], answer = attempt?.observation?.answer;
  const answers = [{ itemId: 'resampling', status: attempt?.status === 'creating' ? 'create_unknown' : attempt?.status ?? 'unasked',
    choice: answer?.value ?? null, label: answer?.label ?? null, questionId: attempt?.questionId ?? null, attemptId: attempt?.id ?? null,
    responderId: answer?.responderId ?? null, answeredAt: answer?.answeredAt ?? null, askerId: attempt?.observation?.askerId ?? null, observedAt: attempt?.observation?.checkedAt ?? null }];
  const calculation = resamplingPlan(input, answers[0].choice);
  const status = ['create_unknown', 'pending'].includes(answers[0].status) ? answers[0].status : answers[0].status === 'unasked' ? 'ready' : calculation.status;
  return { version: 1, seriesId: input.seriesId, sourceHash: hash(input), source: input, policy: POLICY, policyHash: POLICY_HASH,
    participant: state.config.participant, room: state.room, configHash: hash(state.config), answers, ...calculation, status };
}

function validateObservation(observation, status, request) {
  if (!keys(observation, ['createdAt', 'expiresAt', 'checkedAt', 'askerId', 'resolvedAt', 'answer']) || !isId(observation.askerId)) throw new Error('Invalid saved observation.');
  for (const key of ['createdAt', 'expiresAt', 'checkedAt']) if (iso(observation[key]) !== observation[key]) throw new Error('Invalid saved timestamp.');
  const duration = Date.parse(observation.expiresAt) - Date.parse(observation.createdAt);
  if (duration < TTL * 1000 - 1000 || duration > TTL * 1000 + 1000) throw new Error('Question lifetime differs from the saved request.');
  const latest = Date.parse(observation.checkedAt) + CLOCK_SKEW_MS;
  if (Date.parse(observation.createdAt) > latest) throw new Error('Question creation is implausibly in the future. Check the local clock.');
  if (status === 'pending') {
    if (observation.resolvedAt !== null) throw new Error('Pending Question has a resolution timestamp.');
  } else if (iso(observation.resolvedAt) !== observation.resolvedAt || observation.resolvedAt < observation.createdAt
    || Date.parse(observation.resolvedAt) > latest
    || (status === 'expired' ? observation.resolvedAt < observation.expiresAt : observation.resolvedAt > observation.expiresAt)) throw new Error('Invalid Question resolution time.');
  if (status === 'answered') {
    const answer = observation.answer;
    if (!keys(answer, ['value', 'label', 'responderId', 'answeredAt']) || answer.responderId !== request.target_user_id
      || !request.options.some((option) => option.value === answer.value && option.label === answer.label)
      || iso(answer.answeredAt) !== answer.answeredAt || answer.answeredAt !== observation.resolvedAt
      || answer.answeredAt < observation.createdAt || answer.answeredAt > observation.expiresAt) throw new Error('Invalid saved resampling selection evidence.');
  } else if (observation.answer !== null) throw new Error('Unanswered resampling selections must not contain resampling selection evidence.');
}

export function observeQuestion(q, request, questionId, room, checkedAt) {
  if (!isId(questionId) || q?.id !== questionId || q.kind !== 'question' || (q.is_handoff !== undefined && q.is_handoff !== false)
    || q.asker?.type !== 'agent' || !isId(q.asker?.id) || q.prompt !== request.prompt || q.context !== request.context
    || q.responder_scope !== 'direct' || q.target_user_id !== request.target_user_id || q.resolution_policy !== 'first'
    || (q.results !== undefined && q.results !== null) || q.text_input !== null || q.correlation_id !== request.correlation_id || q.reply_to !== null || hash(q.data) !== hash(request.data)
    || (q.room_code ?? q.room?.code) !== room || q.room_code !== undefined && q.room_code !== room
    || q.room !== undefined && q.room?.code !== room || !['pending', 'answered', 'expired', 'cancelled'].includes(q.state)
    || !Array.isArray(q.options) || q.options.length !== request.options.length
    || Array.from(q.options).some((option, index) => option?.value !== request.options[index].value || option?.label !== request.options[index].label
      || (option?.primary !== undefined && option.primary !== false) || (option?.destructive !== undefined && option.destructive !== false))) throw new Error('Question does not match the saved configuration, room, or reviewer.');
  const observation = { createdAt: iso(q.created_at), expiresAt: iso(q.expires_at), checkedAt: iso(checkedAt), askerId: q.asker.id,
    resolvedAt: q.resolved_at === null ? null : iso(q.resolved_at), answer: null };
  let status = q.state === 'answered' ? 'invalid_answer' : q.state;
  if (q.state !== 'answered' && q.answer !== null) throw new Error('Unresolved Question includes an unexpected answer.');
  if (q.state === 'answered') {
    const answer = q.answer;
    try {
      if (!answer || answer.text !== null || answer.responder?.id !== request.target_user_id
        || !request.options.some((option) => option.value === answer.value && option.label === answer.label)) throw new Error('Invalid answer.');
      observation.answer = { value: answer.value, label: answer.label, responderId: answer.responder.id, answeredAt: iso(answer.answered_at) };
      validateObservation(observation, 'answered', request); status = 'answered';
    } catch { observation.answer = null; }
  }
  validateObservation(observation, status, request);
  return { status, observation };
}

export function assertParticipantRoom(rooms, room, participantId) {
  if (!Array.isArray(rooms) || rooms.length > 1000) throw new Error('Invalid room inventory.');
  const matches = rooms.filter((item) => item?.invite_code === room), selected = matches[0];
  if (matches.length !== 1 || selected.type !== 'standard' || selected.is_public !== false || !Array.isArray(selected.members)
    || selected.members.length > 1000 || !selected.members.some((member) => member?.user_id === participantId)) throw new Error('Use a granted standard private room containing the named participant.');
}
