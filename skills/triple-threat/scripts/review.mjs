// Usage, from the root of the repository under review:
// node <skill-dir>/scripts/review.mjs <check-shards|next> <record-file>
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { dirname, posix } from 'node:path';

const DIMENSIONS = ['simplicity', 'correctness', 'security'];
const MAX_ROUNDS = 3;
const MAX_SHARD_LINES = 1000;
// One reviewer covers every dimension of a shard this small, and a shard with a complex file must be this small.
const MAX_COMBINED_LINES = 400;
const COMPLEXITY = ['abstraction', 'context', 'indirection', 'branching', 'calculation', 'side effects', 'nesting'];
const MIN_COMPLEX_CONDITIONS = 4;
const RISKS = ['security', 'concurrency', 'data loss'];
const CONDITIONS = [...COMPLEXITY, ...RISKS];
const WEIGHTS = { high: 10, medium: 3, low: 1 };
const MIN_YIELD = 5;
// Finite, so that a range covered through its last line leaves no gap.
const LAST_LINE = Number.MAX_SAFE_INTEGER;
const WHOLE_FILE = { start: 1, end: LAST_LINE };

// Control characters and line separators are rejected so that a file name cannot add lines to the printed result.
const isText = (value) => typeof value === 'string' && value.trim() !== '' && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value);
const hasRange = (file) => /:\d+-(\d+|end)$/.test(file);
const isList = (value) => Array.isArray(value) && value.length > 0 && value.every(isText);
const isMap = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && Object.keys(value).every(isText);
const isDimensions = (value) => value === 'all' || (isList(value) && value.every((item) => DIMENSIONS.includes(item)));
const oneOf = (values) => [(value) => values.includes(value), `one of ${values.join(', ')}`];
const TEXT = [isText, 'non-empty text on one line'];
const FILES = [isList, 'a non-empty list of files, each on one line'];
const VERDICTS = {
  fix: { optional: ['affects'] },
  reject: { required: ['reason'] },
  escalate: { optional: ['ruling'] },
};
const FIELDS = {
  base: [(value) => isText(value) && /^[^\s-]\S*$/.test(value), 'a git ref'],
  targets: [
    (value) => isList(value) && !value.some(hasRange),
    'a non-empty list of files, each on one line and without a line range',
  ],
  round: [(value) => Number.isInteger(value) && value > 0, 'a positive integer'],
  dimension: oneOf(DIMENSIONS),
  rating: [(value) => isText(value) && !hasRange(value), 'a file on one line and without a line range'],
  function: TEXT,
  met: [
    (value) => isMap(value) && Object.entries(value).every(([name, evidence]) => CONDITIONS.includes(name) && isText(evidence)),
    `an object of "<condition>": "<evidence>", each on one line, with conditions from ${CONDITIONS.join(', ')}`,
  ],
  shard: TEXT,
  split: TEXT,
  files: FILES,
  read: FILES,
  unread: FILES,
  again: [
    (value) => isMap(value) && Object.entries(value).every(([at, question]) => /^.+:\d+$/.test(at) && isText(question)),
    'an object of "<file>:<line>": "<question>", each on one line',
  ],
  severity: oneOf(Object.keys(WEIGHTS)),
  location: TEXT,
  summary: TEXT,
  verdict: oneOf(Object.keys(VERDICTS)),
  reason: TEXT,
  ruling: TEXT,
  affects: [
    (value) => isMap(value) && Object.values(value).every(isDimensions),
    'an object of "<file>" or "<file>:<start>-<end>": "all" or a list of dimensions, with each file on one line',
  ],
};
// The first kind whose `key` is present describes the entry.
const KINDS = [
  { key: 'targets', required: ['targets'], optional: ['base'] },
  { key: 'rating', required: ['round', 'rating', 'function', 'met'], optional: [] },
  { key: 'shard', required: ['round', 'shard', 'files'], optional: [] },
  { key: 'split', required: ['round', 'dimension', 'split', 'files'], optional: [] },
  {
    key: 'verdict',
    required: ['round', 'dimension', 'severity', 'location', 'summary', 'verdict'],
    optional: ['reason'],
  },
  ...['read', 'unread', 'again'].map((key) => ({
    key,
    required: ['round', 'dimension'],
    optional: ['read', 'unread', 'again'],
  })),
];

const [command, recordFile] = process.argv.slice(2);
if (!['check-shards', 'next'].includes(command) || !recordFile) {
  fail([`usage: node ${process.argv[1]} <check-shards|next> <record-file>`]);
}
// Some Windows tools write a byte order mark at the start of a file.
const entries = parse(readFileSync(recordFile, 'utf8').replace(/^\uFEFF/, ''));
const base = entries.find((entry) => entry.base)?.base;
const targets = entries.filter(({ kind }) => kind === 'target').map(({ file }) => file);
const round = entries.reduce((latest, entry) => Math.max(latest, entry.round ?? 0), 1);
const setupProblems = [
  ...(targets.length ? [] : ['the record has no targets']),
  ...roundsThrough(round).filter((r) => !inRound('shard', r).length).map((r) => `round ${r} has no shards`),
];
if (setupProblems.length) fail(setupProblems);

if (command === 'check-shards') checkShards();
else next();

function checkShards() {
  const active = activeFiles(round);
  const shards = groupBy(inRound('shard', round), ({ name }) => name);
  const sizes = shardSizes(shards, active);
  const ratings = new Map(inRound('rating', round).map((rating) => [rating.file, rating]));
  const countMet = (conditions, file) => conditions.filter((condition) => ratings.get(file)?.met[condition]).length;
  const isComplex = ({ file }) => countMet(COMPLEXITY, file) >= MIN_COMPLEX_CONDITIONS;
  const isRisky = ({ file }) => countMet(RISKS, file) > 0;
  const problems = [
    ...(round > 1 ? [...shardProblems(round - 1), ...recordProblems(round - 1), ...unruled(round - 1)] : []),
    ...shardProblems(round),
    ...[...active.keys()].filter((file) => !ratings.has(file)).map((file) => `${file} has no rating in round ${round}`),
    ...[...shards].flatMap(([name, files]) => {
      const complex = files.filter(isComplex).map(({ file }) => file);
      const limit = complex.length ? MAX_COMBINED_LINES : MAX_SHARD_LINES;
      if (files.length === 1 || sizes.get(name) <= limit) return [];
      const reason = complex.length ? ` with complex files (${complex.join(', ')})` : '';
      return [`shard ${name} has ${sizes.get(name)} lines under review; the limit${reason} is ${limit}`];
    }),
  ];
  if (problems.length) fail(problems);

  const shardReviewers = [...shards].flatMap(([name, files]) => {
    const parts = DIMENSIONS.flatMap((dimension) =>
      files
        .flatMap(({ file }) => active.get(file).filter((scope) => scope.dimension === dimension))
        .map((scope) => ({ ...scope, scope: formatScope(scope), returned: marks(round, dimension, scope.file).length > 0 })),
    );
    const isCombined = sizes.get(name) <= MAX_COMBINED_LINES;
    const reviewers = isCombined ? [parts] : [...groupBy(parts, ({ dimension }) => dimension).values()];
    return reviewers.map((reviewer) => ({ name, parts: reviewer }));
  });
  const splitReviewers = [...groupBy(inRound('split', round), ({ name }) => name)].map(([name, splits]) => ({
    name: `${name} (split)`,
    parts: splits.map((split) => ({ ...split, scope: formatScope(split), returned: isReturned(split) })),
  }));
  const reviewers = [...shardReviewers, ...splitReviewers].filter(({ parts }) => !parts.some(({ returned }) => returned));

  const highFixes = inRound('finding', round - 1).filter(({ severity, verdict }) => severity === 'high' && verdict === 'fix');
  const inHighFix = ({ file }) => highFixes.some(({ affects }) => affects.some((affected) => affected.file === file));
  console.log(`round ${round}: shards are valid. Reviewers with no marks recorded:`);
  for (const { name, parts } of reviewers) {
    const effort = parts.some((part) => isComplex(part) || isRisky(part) || inHighFix(part)) ? 'high' : 'medium';
    const scopes = [...groupBy(parts, ({ dimension }) => dimension)].map(
      ([dimension, list]) => `${dimension}: ${list.map(({ scope }) => scope).join(', ')}`,
    );
    console.log(`- ${name} [${effort} effort] ${scopes.join('; ')}`);
  }
  for (const file of new Set(reviewers.flatMap(({ parts }) => parts.map((part) => part.file)))) {
    const { name, met } = ratings.get(file);
    const conditions = Object.entries(met).map(([condition, evidence]) => `${condition} (${evidence})`);
    console.log(`rating: ${file}, ${name}: ${conditions.join('; ') || 'no conditions met'}`);
  }
}

function next() {
  const problems = [...shardProblems(round), ...recordProblems(round)];
  if (problems.length) fail(problems);

  const escalations = unruled(round);
  if (escalations.length) {
    console.log(['ask: get a ruling on each escalation, record it, then rerun', ...escalations].join('\n- '));
    return;
  }

  const active = activeFiles(round + 1);
  if (active.size && round < MAX_ROUNDS) {
    console.log(`review: round ${round + 1}`);
    for (const [scope, list] of groupBy([...active.values()].flat(), formatScope)) {
      console.log(`- ${scope}: ${list.map(({ dimension }) => dimension).join(', ')}`);
    }
    printQuestions(openQuestions());
    return;
  }

  console.log(`stop: ${active.size ? 'cap' : 'clear'} after round ${round}`);
  if (active.size) printYields();
  for (const scope of unreadScopes(round)) console.log(`unread: ${formatScope(scope)} (${scope.dimension})`);
  printQuestions(openQuestions());
}

// A question is open until its file is read in full in a later round, in the same dimension.
function openQuestions() {
  return entries.filter(({ kind, round: asked, file, dimension }) =>
    kind === 'again' && !roundsThrough(round).some((r) => r > asked && isRead(r, dimension, file)),
  );
}

function printQuestions(questions) {
  for (const { file, line, dimension, question } of questions) {
    console.log(`open question: ${file}:${line} (${dimension}) — ${question}`);
  }
}

function printYields() {
  const scores = roundsThrough(round).map((r) => {
    const findings = inRound('finding', r);
    const fixes = findings.filter(({ verdict }) => verdict === 'fix');
    const rejected = findings.filter(({ verdict }) => verdict === 'reject').length;
    const count = (severity) => fixes.filter((fix) => fix.severity === severity).length;
    const value = fixes.reduce((sum, { severity }) => sum + WEIGHTS[severity], 0);
    console.log(`R${r}: ${count('high')} high, ${count('medium')} medium, ${count('low')} low, ${rejected} rejected, yield ${value}`);
    return { r, productive: count('high') > 0 || (value >= MIN_YIELD && rejected <= fixes.length) };
  });
  const lastProductive = scores.findLast(({ productive }) => productive)?.r ?? 0;
  console.log(
    lastProductive === round
      ? 'recommendation: continue (diminishing returns not reached)'
      : `recommendation: stop (diminishing returns from round ${lastProductive + 1})`,
  );
}

// The code to review in round `r`: for each file, the line ranges to review in each dimension.
function activeFiles(r) {
  const scopes = r === 1 ? targets.flatMap((file) => wholeFile(file, DIMENSIONS)) : [
    ...inRound('finding', r - 1).flatMap(({ severity, affects }) => (severity === 'low' ? [] : affects ?? []))
      .flatMap(({ dimensions, ...scope }) => dimensions.map((dimension) => ({ ...scope, dimension }))),
    // These were marked before the round's fixes moved lines, so their ranges no longer apply.
    ...[...unreadScopes(r - 1), ...inRound('again', r - 1)].flatMap(({ file, dimension }) => wholeFile(file, [dimension])),
  ];
  return new Map([...groupBy(scopes, ({ file }) => file)].map(([file, list]) => [
    file,
    DIMENSIONS.flatMap((dimension) =>
      merge(list.filter((scope) => scope.dimension === dimension)).map((range) => ({ file, dimension, ...range })),
    ),
  ]));
}

function wholeFile(file, dimensions) {
  return dimensions.map((dimension) => ({ file, dimension, ...WHOLE_FILE }));
}

function activeScopes(r) {
  return [...activeFiles(r).values()].flat();
}

function unreadScopes(r) {
  return activeScopes(r).filter((scope) => uncovered(scope, marks(r, scope.dimension, scope.file, ['read'])).length);
}

function isRead(r, dimension, file) {
  return !uncovered(WHOLE_FILE, marks(r, dimension, file, ['read'])).length;
}

function shardProblems(r) {
  const active = activeFiles(r);
  const shards = inRound('shard', r);
  const splits = inRound('split', r);
  const splitsOf = ({ dimension, file }) => splits.filter((s) => s.dimension === dimension && s.file === file);
  return [
    ...[...active.keys()].flatMap((file) => {
      const count = shards.filter((shard) => shard.file === file).length;
      return count === 1 ? [] : [`${file} is in ${count} shards of round ${r}; it must be in exactly one`];
    }),
    ...shards.filter(({ file }) => !active.has(file)).map(({ at, file }) => `${at}: ${file} is not under review in round ${r}`),
    ...inactive(splits, active),
    ...splits.flatMap((split, index) =>
      splitsOf(split).some((other) => splits.indexOf(other) < index && overlap(other, split))
        ? [`${split.at}: ${formatScope(split)} is already in a split shard, which cannot be split again`]
        : [],
    ),
    ...inRound('unread', r).flatMap((unread) =>
      uncovered(unread, splitsOf(unread)).map(
        (gap) => `${unread.at}: ${formatScope({ ...unread, ...gap })} is unread but in no ${unread.dimension} split shard`,
      ),
    ),
  ];
}

// The number of lines under review in each shard.
function shardSizes(shards, active) {
  const changed = base ? changedLines() : new Map();
  // Files that git treats as binary have no line counts, and untracked files are not in the diff.
  const linesInFile = (file) => (changed.get(file) >= 0 ? changed.get(file) : wholeFileLines(file));
  const linesInRanges = (file) => merge(active.get(file) ?? []).reduce((sum, { start, end }) => sum + end - start + 1, 0);
  const linesUnderReview = ({ file }) => Math.min(linesInFile(file), linesInRanges(file));
  return new Map([...shards].map(([name, files]) => [name, files.reduce((sum, file) => sum + linesUnderReview(file), 0)]));
}

function recordProblems(r) {
  const active = activeFiles(r);
  return [
    ...activeScopes(r).flatMap((scope) =>
      uncovered(scope, marks(r, scope.dimension, scope.file)).map(
        (gap) => `${formatScope({ ...scope, ...gap })} has no read or unread mark for ${scope.dimension} in round ${r}`,
      ),
    ),
    ...inRound('split', r)
      .filter((split) => !isReturned(split))
      .map((split) => `${split.at}: ${formatScope(split)} has no mark from its ${split.dimension} split reviewer`),
    ...inactive([...inRound('read', r), ...inRound('unread', r), ...inRound('again', r)], active),
    ...inRound('finding', r).flatMap(({ at, severity, verdict, affects }) => {
      if (verdict !== 'fix' || severity === 'low') return [];
      if (!affects) return [`${at}: this ${severity} fix needs "affects"; use {} if it affects no dimension`];
      const complete = affects.length > 0 && affects.every(({ dimensions }) => new Set(dimensions).size === DIMENSIONS.length);
      return complete || severity !== 'high' ? [] : [`${at}: a high fix must affect at least one file, each with "all"`];
    }),
  ];
}

function unruled(r) {
  return inRound('finding', r)
    .filter(({ verdict, ruling }) => verdict === 'escalate' && !ruling)
    .map(({ at, location, summary }) => `${at}: escalation without a ruling: ${location} — ${summary}`);
}

function inactive(list, active) {
  return list
    .filter(({ file, dimension }) => !active.get(file)?.some((scope) => scope.dimension === dimension))
    .map(({ at, file, dimension, round: r }) => `${at}: ${file} is not under ${dimension} review in round ${r}`);
}

function inRound(kind, r) {
  return entries.filter((entry) => entry.kind === kind && entry.round === r);
}

function marks(r, dimension, file, kinds = ['read', 'unread']) {
  return kinds.flatMap((kind) => inRound(kind, r)).filter((mark) => mark.dimension === dimension && mark.file === file);
}

// The record is in order, so only marks after a split can come from its own reviewer.
function isReturned(split) {
  return marks(split.round, split.dimension, split.file).some(
    (mark) => overlap(mark, split) && entries.indexOf(mark) > entries.indexOf(split),
  );
}

function overlap(a, b) {
  return a.start <= b.end && b.start <= a.end;
}

// The parts of `scope` that none of `ranges` covers.
function uncovered(scope, ranges) {
  const gaps = [];
  let { start } = scope;
  for (const range of ranges.filter((r) => overlap(r, scope)).sort((a, b) => a.start - b.start)) {
    if (range.start > start) gaps.push({ start, end: range.start - 1 });
    start = Math.max(start, range.end + 1);
  }
  if (start <= scope.end) gaps.push({ start, end: scope.end });
  return gaps;
}

// Joins ranges that overlap or meet: the lines outside every gap between them.
function merge(ranges) {
  return uncovered(WHOLE_FILE, uncovered(WHOLE_FILE, ranges));
}

function formatScope({ file, start, end }) {
  if (start === 1 && end === LAST_LINE) return file;
  return `${file}:${start}-${end === LAST_LINE ? 'end' : end}`;
}

// The number of changed lines of each file that differs from `base`.
function changedLines() {
  const args = ['-C', process.cwd(), 'diff', '--numstat', '-M', '-z', base, '--'];
  // Windows looks for git.exe in `cwd` before PATH, so `cwd` must not be the repository under review.
  // Git's warnings contain unescaped file names, so `stdio` keeps them out of the printed result.
  const options = { cwd: dirname(process.execPath), encoding: 'utf8', maxBuffer: Infinity, stdio: 'pipe' };
  const fields = execFileSync('git', args, options).split('\0');
  const changed = new Map();
  while (fields.length > 1) {
    const [added, deleted, ...rest] = fields.shift().split('\t');
    const path = rest.join('\t');
    // A renamed file has no path here; its old and new names are the next two fields.
    changed.set(path || fields.splice(0, 2)[1], Number(added) + Number(deleted));
  }
  return changed;
}

function wholeFileLines(file) {
  // A symlink in an untrusted repository could lead to an endless or unreadable file, so no folder may be one either.
  const stat = (path) => lstatSync(path, { throwIfNoEntry: false });
  const folders = file.split('/').slice(0, -1).map((_, index, names) => names.slice(0, index + 1).join('/'));
  const isFile = folders.every((folder) => stat(folder)?.isDirectory()) && stat(file)?.isFile();
  return isFile ? readFileSync(file, 'utf8').trimEnd().split('\n').length : 0;
}

function groupBy(list, key) {
  const groups = new Map();
  for (const item of list) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  return groups;
}

function roundsThrough(last) {
  return Array.from({ length: last }, (_, index) => index + 1);
}

function parse(text) {
  const parsed = [];
  const problems = [];
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    const at = `line ${index + 1}`;
    const { value, error } = parseLine(line);
    if (error) problems.push(`${at}: ${error}`);
    else parsed.push(...flatten(value).map((entry) => ({ ...entry, at })));
  }
  problems.push(
    ...parsed
      .flatMap((entry) => [entry, ...(entry.affects ?? []).map((scope) => ({ ...scope, at: entry.at }))])
      .filter(({ start, end }) => start < 1 || start > end)
      .map((scope) => `${scope.at}: ${formatScope(scope)} is not a valid line range`),
    ...parsed
      .filter(({ kind, at, file, ...scope }) =>
        kind === 'unread' && parsed.some((read) => read.kind === 'read' && read.at === at && read.file === file && overlap(read, scope)),
      )
      .map((scope) => `${scope.at}: ${formatScope(scope)} is marked both read and unread`),
  );
  if (problems.length) fail(problems);
  return parsed;
}

function parseLine(line) {
  let value;
  try {
    value = JSON.parse(line);
  } catch {
    return { error: 'not valid JSON; write one complete object per line' };
  }
  const kind = isMap(value) && KINDS.find(({ key }) => Object.hasOwn(value, key));
  if (!kind) return { error: `expected an object with one of ${KINDS.map(({ key }) => key).join(', ')}` };
  const verdict = VERDICTS[value.verdict];
  const required = [...kind.required, ...(verdict?.required ?? [])];
  const allowed = [...new Set([...required, ...kind.optional, ...(verdict?.optional ?? [])])];
  const errors = [
    ...required.filter((field) => !Object.hasOwn(value, field)).map((field) => `"${field}" is missing`),
    ...Object.keys(value).filter((field) => !allowed.includes(field)).map((field) => `"${field}" does not belong in a ${kind.key} entry`),
    ...allowed
      .filter((field) => Object.hasOwn(value, field) && !FIELDS[field][0](value[field]))
      .map((field) => `"${field}" must be ${FIELDS[field][1]}`),
  ];
  return errors.length ? { error: errors.join('; ') } : { value };
}

// One entry per file, so that each rule can filter by kind, round, dimension, and file.
function flatten(value) {
  const { round: r, dimension } = value;
  if (value.targets) {
    return value.targets.map((file) => ({ kind: 'target', base: value.base, file: posix.normalize(file) }));
  }
  if (value.rating) return [{ kind: 'rating', round: r, file: posix.normalize(value.rating), name: value.function, met: value.met }];
  if (value.shard) return value.files.map((file) => ({ kind: 'shard', round: r, name: value.shard, file: posix.normalize(file) }));
  if (value.split) return value.files.map((file) => ({ kind: 'split', round: r, dimension, name: value.split, ...parseScope(file) }));
  if (value.verdict) {
    const affects = value.affects && Object.entries(value.affects).map(([file, dimensions]) => ({
      ...parseScope(file),
      dimensions: dimensions === 'all' ? DIMENSIONS : dimensions,
    }));
    return [{ ...value, kind: 'finding', affects }];
  }
  return [
    ...['read', 'unread'].flatMap((kind) =>
      (value[kind] ?? []).map((file) => ({ kind, round: r, dimension, ...parseScope(file) })),
    ),
    ...Object.entries(value.again ?? {}).map(([location, question]) => {
      const colon = location.lastIndexOf(':');
      const file = posix.normalize(location.slice(0, colon));
      return { kind: 'again', round: r, dimension, file, line: location.slice(colon + 1), question };
    }),
  ];
}

function parseScope(text) {
  const { file, start, end } = /^(?<file>.+?)(?::(?<start>\d+)-(?<end>\d+|end))?$/.exec(text).groups;
  return {
    file: posix.normalize(file),
    start: Number(start ?? 1),
    end: !end || end === 'end' ? LAST_LINE : Number(end),
  };
}

function fail(problems) {
  console.error(problems.map((problem) => `error: ${problem}`).join('\n'));
  process.exit(1);
}
