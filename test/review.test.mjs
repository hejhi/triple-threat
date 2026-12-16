import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../skills/triple-threat/scripts/review.mjs', import.meta.url));
const dirs = [];
after(() => dirs.forEach((dir) => rmSync(dir, { recursive: true })));

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'review-'));
  dirs.push(dir);
  return dir;
}

// The user's git settings, such as line-ending conversion or commit signing, must not change the results.
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_CONFIG_GLOBAL = join(tempDir(), 'no-settings');

// Strings are written as they are, to test malformed lines. For check-shards, files are rated as simple unless the test rates any.
function run(command, entries, cwd = tempDir()) {
  if (command === 'check-shards' && !entries.flat().some((entry) => entry.rating)) {
    const shards = entries.flat().filter((entry) => entry.shard);
    const files = entries.flat().flatMap((entry) => entry.targets ?? (entry.shard ? entry.files : []));
    entries = [...entries, ...shards.flatMap(({ round }) => files.map((file) => rating(round, file)))];
  }
  const record = join(tempDir(), 'record.jsonl');
  const lines = entries.flat().map((entry) => (typeof entry === 'string' ? entry : JSON.stringify(entry)));
  writeFileSync(record, lines.join('\n'));
  const { status, stdout, stderr } = spawnSync(process.execPath, [script, command, record], { cwd, encoding: 'utf8' });
  return { status, out: stdout.trim().split('\n'), errors: stderr.trim().split('\n') };
}

function succeeds(command, entries, expected, cwd) {
  const { status, out, errors } = run(command, entries, cwd);
  assert.deepEqual({ status, out, errors }, { status: 0, out: expected, errors: [''] });
}

// The ratings printed after the reviewers have their own test.
function listsReviewers(entries, expected, cwd) {
  const { status, out, errors } = run('check-shards', entries, cwd);
  const reviewers = out.filter((line) => !line.startsWith('rating: '));
  assert.deepEqual({ status, reviewers, errors }, { status: 0, reviewers: expected, errors: [''] });
}

function failsWith(command, entries, ...messages) {
  const { status, out, errors } = run(command, entries);
  assert.deepEqual({ status, out }, { status: 1, out: [''] });
  assert.equal(errors.length, messages.length, errors.join('\n'));
  messages.forEach((message, index) => assert.match(errors[index], message));
}

const DIMENSIONS = ['simplicity', 'correctness', 'security'];
const marks = (round, dimension, fields) => ({ round, dimension, ...fields });
const readAll = (round, files) => DIMENSIONS.map((dimension) => marks(round, dimension, { read: files }));
const shard = (round, name, ...files) => ({ round, shard: name, files });
const rating = (round, file, met = {}) => ({ round, rating: file, function: 'main', met });
const finding = (round, severity, verdict, rest) => ({
  round, dimension: 'security', severity, location: 'a.ts:1', summary: 'summary', verdict, ...rest,
});
const setup = [{ targets: ['a.ts', 'b.ts'] }, shard(1, 'A', 'a.ts', 'b.ts')];
const reviewed = [...setup, ...readAll(1, ['a.ts', 'b.ts'])];
// One file that only security still has to mark.
const securityLeft = [
  { targets: ['a.ts'] }, shard(1, 'A', 'a.ts'),
  marks(1, 'simplicity', { read: ['a.ts'] }), marks(1, 'correctness', { read: ['a.ts'] }),
];
// Two files in one shard that only security still has to mark.
const bothLeft = [
  ...setup, marks(1, 'simplicity', { read: ['a.ts', 'b.ts'] }), marks(1, 'correctness', { read: ['a.ts', 'b.ts'] }),
];
const split = (name, ...files) => marks(1, 'security', { split: name, files });
const HEADER = 'round 1: shards are valid. Reviewers with no marks recorded:';

function folder(files) {
  const cwd = tempDir();
  for (const [name, lines] of Object.entries(files)) writeFileSync(join(cwd, name), 'x\n'.repeat(lines));
  return cwd;
}

test('check-shards lists one reviewer for a small shard, or one per dimension, until their marks are recorded', () => {
  const entries = [{ targets: ['a.ts', './b.ts', 'c.ts'] }, shard(1, 'A', 'a.ts'), shard(1, 'B', 'b.ts', 'c.ts')];
  const cwd = folder({ 'a.ts': 401, 'b.ts': 200, 'c.ts': 200 });
  listsReviewers(entries, [
    HEADER, '- A [medium effort] simplicity: a.ts', '- A [medium effort] correctness: a.ts', '- A [medium effort] security: a.ts',
    '- B [medium effort] simplicity: b.ts, c.ts; correctness: b.ts, c.ts; security: b.ts, c.ts',
  ], cwd);
  listsReviewers([...entries, marks(1, 'simplicity', { read: ['a.ts'] }), marks(1, 'simplicity', { read: ['b.ts'] })],
    [HEADER, '- A [medium effort] correctness: a.ts', '- A [medium effort] security: a.ts'], cwd);
});

test('later rounds use the same reviewer limit, with the code and dimensions each file needs', () => {
  const round2 = 'round 2: shards are valid. Reviewers with no marks recorded:';
  const cwd = folder({ 'a.ts': 900, 'b.ts': 900 });
  const reviewers = (affects, expected) =>
    listsReviewers([...reviewed, finding(1, 'medium', 'fix', { affects }), shard(2, 'A', 'a.ts', 'b.ts')], [round2, ...expected], cwd);
  // Lines 101-200 are under review in two dimensions and count once.
  reviewers({ 'a.ts:1-200': ['security'], 'a.ts:101-300': ['correctness'], 'b.ts:801-900': ['correctness', 'security'] },
    ['- A [medium effort] correctness: a.ts:101-300, b.ts:801-900; security: a.ts:1-200, b.ts:801-900']);
  reviewers({ 'a.ts:1-200': ['security'], 'a.ts:101-301': ['correctness'], 'b.ts:801-900': ['correctness', 'security'] },
    ['- A [medium effort] correctness: a.ts:101-301, b.ts:801-900', '- A [medium effort] security: a.ts:1-200, b.ts:801-900']);
});

test('a range counts no more lines than its whole file would', () => {
  const { cwd, write } = repository({ 'a.ts': 900 });
  write('a.ts', 910);
  listsReviewers([
    { targets: ['a.ts'], base: 'HEAD' }, shard(1, 'A', 'a.ts'), ...readAll(1, ['a.ts']),
    finding(1, 'medium', 'fix', { affects: { 'a.ts:1-800': ['correctness', 'security'] } }), shard(2, 'A', 'a.ts'),
  ], ['round 2: shards are valid. Reviewers with no marks recorded:', '- A [medium effort] correctness: a.ts:1-800; security: a.ts:1-800'], cwd);
});

test('split entries with the same name go to one reviewer', () => {
  const part = { unread: ['a.ts:401-end'] };
  listsReviewers([
    ...securityLeft.slice(0, 3), marks(1, 'correctness', { read: ['a.ts:1-400'], ...part }), marks(1, 'security', { read: ['a.ts:1-400'], ...part }),
    marks(1, 'correctness', { split: 'A1', files: part.unread }), split('A1', 'a.ts:401-600'), split('A2', 'a.ts:601-end'),
  ], [HEADER, '- A1 (split) [medium effort] correctness: a.ts:401-end; security: a.ts:401-600', '- A2 (split) [medium effort] security: a.ts:601-end']);
});

test('check-shards rejects missing, duplicated, and unlisted files', () => {
  failsWith('check-shards', [{ targets: ['a.ts', 'b.ts'] }, shard(1, 'A', 'a.ts'), shard(1, 'B', 'a.ts', 'c.ts')],
    /a\.ts is in 2 shards/, /b\.ts is in 0 shards/, /line 3: c\.ts is not under review in round 1/);
});

function repository(files) {
  const cwd = tempDir();
  const write = (name, lines) => writeFileSync(join(cwd, name), 'x\n'.repeat(lines));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd });
  for (const [name, lines] of Object.entries(files)) write(name, lines);
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'init');
  return { cwd, write, git };
}

const sized = (cwd, files, base) => run('check-shards', [{ targets: files, base }, shard(1, 'A', ...files)], cwd);

test('check-shards counts whole files for a path target', () => {
  const cwd = tempDir();
  for (const name of ['a.ts', 'b.ts', 'c.ts']) writeFileSync(join(cwd, name), 'x\n'.repeat(name === 'c.ts' ? 1 : 500));
  assert.equal(sized(cwd, ['a.ts', 'b.ts']).status, 0);
  assert.deepEqual(sized(cwd, ['a.ts', 'b.ts', 'c.ts']).errors, ['error: shard A has 1001 lines under review; the limit is 1000']);
  writeFileSync(join(cwd, 'a.ts'), 'x\n'.repeat(5000));
  assert.equal(sized(cwd, ['a.ts']).status, 0);
});

test('four conditions make a file complex, which limits its shard and raises its effort', () => {
  const met = { abstraction: '3-9 parses bytes', branching: '12 branches', 'side effects': '20 writes', nesting: '15-30' };
  const { nesting, ...three } = met;
  const entries = (conditions, ...files) => [{ targets: files }, shard(1, 'A', ...files), rating(1, 'a.ts', conditions), ...files.slice(1).map((file) => rating(1, file))];
  const cwd = folder({ 'a.ts': 200, 'b.ts': 200, 'c.ts': 1 });
  succeeds('check-shards', entries(met, 'a.ts', 'b.ts'), [
    HEADER, '- A [high effort] simplicity: a.ts, b.ts; correctness: a.ts, b.ts; security: a.ts, b.ts',
    'rating: a.ts, main: abstraction (3-9 parses bytes); branching (12 branches); side effects (20 writes); nesting (15-30)',
    'rating: b.ts, main: no conditions met',
  ], cwd);
  assert.deepEqual(run('check-shards', entries(met, 'a.ts', 'b.ts', 'c.ts'), cwd).errors,
    ['error: shard A has 401 lines under review; the limit with complex files (a.ts) is 400']);
  const scope = 'a.ts, b.ts, c.ts';
  listsReviewers(entries(three, 'a.ts', 'b.ts', 'c.ts'),
    [HEADER, ...DIMENSIONS.map((dimension) => `- A [medium effort] ${dimension}: ${scope}`)], cwd);
  listsReviewers(entries(met, 'a.ts'), [HEADER, ...DIMENSIONS.map((dimension) => `- A [high effort] ${dimension}: a.ts`)], folder({ 'a.ts': 401 }));
});

test('any risk raises effort without making a file complex', () => {
  const three = { abstraction: '3-9', branching: '12 branches', nesting: '15-30' };
  const cwd = folder({ 'a.ts': 300, 'b.ts': 101 });
  for (const risk of ['security', 'concurrency', 'data loss']) {
    const entries = [{ targets: ['a.ts', 'b.ts'] }, shard(1, 'A', 'a.ts', 'b.ts'), rating(1, 'a.ts', { ...three, [risk]: '40' }), rating(1, 'b.ts')];
    listsReviewers(entries, [HEADER, ...DIMENSIONS.map((dimension) => `- A [high effort] ${dimension}: a.ts, b.ts`)], cwd);
  }
});

test('every file needs a rating in each round', () => {
  failsWith('check-shards', [...setup, rating(1, 'a.ts')], /b\.ts has no rating in round 1/);
  const again = finding(1, 'medium', 'fix', { affects: { 'a.ts': ['security'] } });
  failsWith('check-shards', [...reviewed, rating(1, 'a.ts'), rating(1, 'b.ts'), again, shard(2, 'A', 'a.ts')], /a\.ts has no rating in round 2/);
});

test('files affected by a high fix get high effort in the next round', () => {
  const fixes = [finding(1, 'high', 'fix', { affects: { 'a.ts': 'all' } }), finding(1, 'medium', 'fix', { affects: { 'b.ts': ['security'] } })];
  listsReviewers([...reviewed, ...fixes, shard(2, 'A', 'a.ts'), shard(2, 'B', 'b.ts')], [
    'round 2: shards are valid. Reviewers with no marks recorded:',
    '- A [high effort] simplicity: a.ts; correctness: a.ts; security: a.ts', '- B [medium effort] security: b.ts',
  ]);
});

test('check-shards counts added and deleted lines for a git ref, and whole untracked files', () => {
  const { cwd, write } = repository({ 'a.ts': 1500, 'b.ts': 2000 });
  write('a.ts', 1490);
  write('b.ts', 2050);
  write('c.ts', 960);
  assert.equal(sized(cwd, ['a.ts', 'b.ts'], 'HEAD').status, 0);
  assert.match(sized(cwd, ['a.ts', 'b.ts', 'c.ts'], 'HEAD').errors[0], /shard A has 1020 lines/);
  write('a.ts', 100);
  assert.match(sized(cwd, ['a.ts', 'b.ts'], 'HEAD').errors[0], /shard A has 1450 lines/);
});

test('check-shards counts only the changed lines of a renamed file', () => {
  const { cwd, write, git } = repository({ 'a.ts': 600, 'b.ts': 600 });
  git('config', 'diff.renames', 'false');
  git('mv', 'a.ts', 'a2.ts');
  write('a2.ts', 601);
  write('b.ts', 100);
  assert.deepEqual(sized(cwd, ['a2.ts', 'b.ts'], 'HEAD').errors, ['']);
  write('b.ts', 1600);
  assert.match(sized(cwd, ['a2.ts', 'b.ts'], 'HEAD').errors[0], /shard A has 1001 lines/);
});

test('a changed file outside the record cannot affect the line counts', () => {
  const { cwd, write, git } = repository({ 'a.ts': 1, 'b.ts': 1 });
  const blob = git('rev-parse', 'HEAD:a.ts').toString().trim();
  for (const name of ['a.ts\tnotes.md', '\tnotes.md']) git('update-index', '--add', '--cacheinfo', `100644,${blob},${name}`);
  git('commit', '-qm', 'tabs');
  write('a.ts', 1000);
  write('b.ts', 3);
  assert.deepEqual(sized(cwd, ['a.ts', 'b.ts'], 'HEAD').errors, ['error: shard A has 1001 lines under review; the limit is 1000']);
});

test('check-shards does not print warnings from git', () => {
  const { cwd } = repository({ 'a.ts': 1 });
  writeFileSync(join(cwd, '.gitattributes'), '*.ts text eol=lf\n');
  writeFileSync(join(cwd, 'a.ts'), 'x\r\ny\r\n');
  assert.deepEqual(sized(cwd, ['a.ts'], 'HEAD').errors, ['']);
});

test('check-shards counts files that git treats as binary', () => {
  const { cwd, write } = repository({ 'a.ts': 1, 'b.ts': 1 });
  write('a.ts', 900);
  write('b.ts', 900);
  writeFileSync(join(cwd, '.gitattributes'), '*.ts -diff\n');
  assert.match(sized(cwd, ['a.ts', 'b.ts'], 'HEAD').errors[0], /shard A has 1800 lines/);
});

test('check-shards matches file names literally', () => {
  const { cwd, write } = repository({ 'A.ts': 1 });
  write('A.ts', 2);
  write('[A].ts', 900);
  write('b.ts', 900);
  assert.match(sized(cwd, ['[A].ts', 'b.ts'], 'HEAD').errors[0], /shard A has 1800 lines/);
});

test('check-shards does not run a git program from the repository under review', () => {
  const { cwd, write } = repository({ 'a.ts': 1, 'b.ts': 1 });
  for (const name of ['git', 'git.exe']) {
    write(name, 1);
    chmodSync(join(cwd, name), 0o755);
  }
  // Windows searches the current folder first; "." in PATH has the same effect on other platforms.
  const path = process.env.PATH;
  process.env.PATH = `.${delimiter}${path}`;
  try {
    assert.deepEqual(sized(cwd, ['a.ts', 'b.ts'], 'HEAD').errors, ['']);
  } finally {
    process.env.PATH = path;
  }
});

test('check-shards does not follow symlinks', () => {
  const cwd = tempDir();
  const link = (target, name) => symlinkSync(join(cwd, target), join(cwd, name), 'junction');
  mkdirSync(join(cwd, 'dir'));
  writeFileSync(join(cwd, 'dir', 'a.ts'), 'x\n'.repeat(2000));
  link('dir', 'linked');
  link('loop', 'loop');
  assert.deepEqual(sized(cwd, ['linked/a.ts', 'loop', 'loop/a.ts']).errors, ['']);
});

test('split shards must cover all unread code without overlapping', () => {
  const entries = [...securityLeft, marks(1, 'security', { read: ['a.ts:1-400'], unread: ['a.ts:401-end'] })];
  failsWith('check-shards', entries, /line 5: a\.ts:401-end is unread but in no security split shard/);
  failsWith('next', [...entries, split('A1', 'a.ts:401-800'), marks(1, 'security', { read: ['a.ts:401-800'] })], /line 5: a\.ts:801-end is unread but in no security split shard/);

  const covered = [...entries, split('A1', 'a.ts:401-800'), split('A2', 'a.ts:801-end')];
  failsWith('check-shards', [...covered, split('A3', 'a.ts:600-700')],
    /line 8: a\.ts:600-700 is already in a split shard, which cannot be split again/);
  const sharedLine = [split('A1', 'a.ts:401-800'), split('A2', 'a.ts:800-end')];
  for (const splits of [sharedLine, [...sharedLine].reverse()]) {
    failsWith('check-shards', [...entries, ...splits], /line 7: a\.ts:\d+-\w+ is already in a split shard/);
  }

  const halfway = [...covered, marks(1, 'security', { read: ['a.ts:401-800'] })];
  listsReviewers(halfway, [HEADER, '- A2 (split) [medium effort] security: a.ts:801-end']);
  failsWith('next', halfway, /line 7: a\.ts:801-end has no mark from its security split reviewer/);
  succeeds('next', [...halfway, marks(1, 'security', { read: ['a.ts:801-end'] })], ['stop: clear after round 1']);
  succeeds('next', [...halfway, marks(1, 'security', { unread: ['a.ts:801-end'] })], ['review: round 2', '- a.ts: security']);
});

test('a split shard needs a reviewer until marks recorded after it overlap it', () => {
  const part = marks(1, 'security', { read: ['a.ts:1-400'], unread: ['a.ts:401-end'] });
  listsReviewers([...securityLeft, part, split('A1', 'a.ts:390-end')], [HEADER, '- A1 (split) [medium effort] security: a.ts:390-end']);
  listsReviewers([...securityLeft, part, split('A1', 'a.ts:401-end'), marks(1, 'security', { unread: ['a.ts:401-end'] })], [HEADER]);
});

test('unread code is matched to split shards by range, file, and dimension', () => {
  listsReviewers([
    ...securityLeft, marks(1, 'security', { read: ['a.ts:1-100', 'a.ts:201-300', 'a.ts:401-end'], unread: ['a.ts:101-200', 'a.ts:301-400'] }),
    split('A1', 'a.ts:101-200'), split('A2', 'a.ts:301-400'),
  ], [HEADER, '- A1 (split) [medium effort] security: a.ts:101-200', '- A2 (split) [medium effort] security: a.ts:301-400']);
  failsWith('check-shards', [
    ...securityLeft, marks(1, 'security', { read: ['a.ts:300-end', 'a.ts:1-100'], unread: ['a.ts:101-299'] }),
    split('A1', 'a.ts:101-150', 'a.ts:200-299'),
  ], /a\.ts:151-199 is unread/);
  failsWith('check-shards', [...securityLeft, marks(1, 'security', { unread: ['a.ts'] }), marks(1, 'correctness', { split: 'A1', files: ['a.ts'] })],
    /a\.ts is unread but in no security split shard/);
  failsWith('check-shards', [...bothLeft, marks(1, 'security', { unread: ['a.ts', 'b.ts'] }), split('A1', 'a.ts')],
    /b\.ts is unread but in no security split shard/);
});

test('an unread mark counts only for its own file and dimension', () => {
  const unread = [marks(1, 'security', { unread: ['a.ts'] }), split('A1', 'a.ts'), marks(1, 'security', { read: ['a.ts'] })];
  failsWith('next', [...bothLeft, ...unread], /b\.ts has no read or unread mark for security/);
  failsWith('next', [...securityLeft.slice(0, 3), ...unread], /a\.ts has no read or unread mark for correctness/);
});

test('one entry cannot mark the same lines as both read and unread', () => {
  failsWith('next', [...securityLeft, marks(1, 'security', { read: ['a.ts'], unread: ['a.ts:401-end'] })],
    /line 5: a\.ts:401-end is marked both read and unread/);
});

test('marks and splits must be within the round', () => {
  failsWith('next', [...securityLeft, marks(1, 'security', { read: ['a.ts'], again: { 'z.ts:4': 'question?' } })],
    /z\.ts is not under security review in round 1/);
  failsWith('check-shards', [...securityLeft, marks(1, 'security', { read: ['a.ts'] }), split('A1', 'z.ts')],
    /z\.ts is not under security review in round 1/);
  failsWith('next', [
    ...reviewed, finding(1, 'medium', 'fix', { affects: { 'a.ts': ['security'] } }), shard(2, 'A', 'a.ts'),
    marks(2, 'security', { read: ['a.ts'] }), marks(2, 'correctness', { read: ['a.ts'] }),
  ], /a\.ts is not under correctness review in round 2/);
});

test('next names the lines of a file that no mark accounts for', () => {
  failsWith('next', [...securityLeft, marks(1, 'security', { read: ['a.ts:1-400'] })],
    /a\.ts:401-end has no read or unread mark for security in round 1/);
});

test('next requires a mark for every file and dimension', () => {
  failsWith('next', [
    ...setup, marks(1, 'simplicity', { read: ['a.ts', 'b.ts'] }), marks(1, 'correctness', { read: ['a.ts'] }),
    marks(1, 'security', { read: ['a.ts', 'b.ts'] }),
  ], /b\.ts has no read or unread mark for correctness in round 1/);
});

test('next requires "affects" on high and medium fixes', () => {
  failsWith('next', [...reviewed, finding(1, 'medium', 'fix')], /line 6: this medium fix needs "affects"/);
  for (const affects of [{}, { 'a.ts': ['security'] }, { 'a.ts': 'all', 'b.ts': ['security'] }]) {
    failsWith('next', [...reviewed, finding(1, 'high', 'fix', { affects })], /line 6: a high fix must affect at least one file/);
  }
});

test('next reviews what fixes affect, including files outside the target', () => {
  succeeds('next', [
    ...reviewed,
    finding(1, 'high', 'fix', { affects: { './a.ts': 'all' } }),
    finding(1, 'medium', 'fix', { affects: { 'b.ts': ['security', 'correctness'], 'lib/c.ts': ['correctness'] } }),
    finding(1, 'medium', 'fix', { affects: {} }),
    finding(1, 'low', 'fix'),
    finding(1, 'high', 'reject', { reason: 'not reachable' }),
  ], ['review: round 2', '- a.ts: simplicity, correctness, security', '- b.ts: correctness, security', '- lib/c.ts: correctness']);
});

test('next narrows a file to the ranges that fixes affect in each dimension', () => {
  const fixes = (...affects) => affects.map((value) => finding(1, 'medium', 'fix', { affects: value }));
  succeeds('next', [...reviewed, ...fixes(
    { './a.ts:10-20': ['security', 'correctness'], 'a.ts:50-60': ['security'] }, { 'a.ts:15-30': ['security'], 'a.ts:31-40': ['security'] },
    { 'b.ts:5-9': ['correctness'] }, { 'b.ts': ['correctness'] },
  )], ['review: round 2', '- a.ts:10-20: correctness', '- a.ts:10-40: security', '- a.ts:50-60: security', '- b.ts: correctness']);
});

test('a later round needs marks only for the ranges under review', () => {
  const entries = [...reviewed, finding(1, 'medium', 'fix', { affects: { 'a.ts:10-40': ['security'] } }), shard(2, 'A', 'a.ts')];
  succeeds('next', [...entries, marks(2, 'security', { read: ['a.ts:10-40'] })], ['stop: clear after round 2']);
  failsWith('next', [...entries, marks(2, 'security', { read: ['a.ts:10-30'] })], /a\.ts:31-40 has no read or unread mark for security in round 2/);
});

test('unread code and open questions put the whole file back under review', () => {
  const entries = [...reviewed, finding(1, 'medium', 'fix', { affects: { 'a.ts:10-40': ['security'] } }), shard(2, 'A', 'a.ts')];
  const files = ['a.ts:10-40'];
  const unread = marks(2, 'security', { unread: files });
  succeeds('next', [...entries, unread, marks(2, 'security', { split: 'A1', files }), unread], ['review: round 3', '- a.ts: security']);
  succeeds('next', [...entries, marks(2, 'security', { read: files, again: { 'a.ts:12': 'overflow?' } })],
    ['review: round 3', '- a.ts: security', 'open question: a.ts:12 (security) — overflow?']);
});

test('next stops once nothing needs another review', () => {
  succeeds('next', [...reviewed, finding(1, 'low', 'fix', { affects: { 'a.ts': 'all' } })], ['stop: clear after round 1']);
});

test('every open question adds a round for its file and dimension', () => {
  const look = (question) => ['- a.ts: security', `open question: a.ts:40 (security) — ${question}`];
  const ask = (round, question) => marks(round, 'security', { read: ['a.ts'], again: { 'a.ts:40': question } });
  const first = [...reviewed, ask(1, 'first?')];
  succeeds('next', first, ['review: round 2', ...look('first?')]);
  const second = [...first, shard(2, 'A', 'a.ts'), ask(2, 'second?')];
  succeeds('next', second, ['review: round 3', ...look('second?')]);
  succeeds('next', [...second, finding(2, 'medium', 'fix', { affects: { 'b.ts': ['simplicity'] } })],
    ['review: round 3', '- b.ts: simplicity', ...look('second?')]);
  const { out } = run('next', [...second, shard(3, 'A', 'a.ts'), ask(3, 'third?')]);
  assert.equal(out[0], 'stop: cap after round 3');
  assert.deepEqual(out.filter((line) => line.startsWith('open question')), [look('third?')[1]]);
});

test('a question stays open until its file is read in full again in its dimension', () => {
  const asked = [...reviewed, marks(1, 'security', { again: { 'a.ts:40': 'first?' } })];
  succeeds('next', [...asked, shard(2, 'A', 'a.ts'), marks(2, 'security', { read: ['a.ts'] })], ['stop: clear after round 2']);
  const files = ['a.ts:31-end'];
  succeeds('next', [
    ...asked, finding(1, 'medium', 'fix', { affects: { 'a.ts': ['simplicity'] } }),
    shard(2, 'A', 'a.ts'), marks(2, 'simplicity', { read: ['a.ts'] }), marks(2, 'security', { read: ['a.ts:1-30'], unread: files }),
    marks(2, 'security', { split: 'A1', files }), marks(2, 'security', { unread: files }),
  ], ['review: round 3', '- a.ts: security', 'open question: a.ts:40 (security) — first?']);
});

test('escalations block progress until they have a ruling', () => {
  const { status, out } = run('next', [...reviewed, finding(1, 'high', 'escalate')]);
  assert.equal(status, 0);
  assert.match(out[0], /^ask: /);
  assert.equal(out[1], '- line 6: escalation without a ruling: a.ts:1 — summary');
  const fix = finding(1, 'high', 'fix', { affects: { 'a.ts': 'all' } });
  failsWith('check-shards', [...reviewed, finding(1, 'high', 'escalate'), fix, shard(2, 'A', 'a.ts')], /line 6: escalation without a ruling/);
  succeeds('next', [...reviewed, finding(1, 'high', 'escalate', { ruling: 'declined' })], ['stop: clear after round 1']);
  assert.match(run('next', [...reviewed, finding(1, 'high', 'escalate', { reason: 'changes the API' })]).out[0], /^ask: /);
});

test('check-shards rejects a round started from an incomplete one', () => {
  failsWith('check-shards', [
    ...setup, readAll(1, ['a.ts']), finding(1, 'high', 'fix', { affects: { 'a.ts': 'all' } }), shard(2, 'A', 'a.ts'),
  ], /b\.ts has no .* simplicity in round 1/, /b\.ts has no .* correctness in round 1/, /b\.ts has no .* security in round 1/,
  /b\.ts is in 0 shards of round 2/);
  failsWith('check-shards', [...reviewed, shard(3, 'A', 'a.ts')], /round 2 has no shards/);
  failsWith('check-shards', [
    ...securityLeft, marks(1, 'security', { read: ['a.ts:1-400'], unread: ['a.ts:401-end'] }), shard(2, 'A', 'a.ts'),
  ], /line 5: a\.ts:401-end is unread but in no security split shard/);
});

const DETAILS = { fix: { affects: { 'a.ts': 'all' } }, reject: { reason: 'style' }, escalate: { ruling: 'declined' } };

// Each round is a list of [severity, verdict, count].
function fullRounds(...rounds) {
  return [{ targets: ['a.ts'] }, ...rounds.flatMap((findings, index) => [
    shard(index + 1, 'A', 'a.ts'),
    ...readAll(index + 1, ['a.ts']),
    ...findings.flatMap(([severity, verdict, count]) => Array(count).fill(
      finding(index + 1, severity, verdict, DETAILS[verdict]),
    )),
  ])];
}

test('next scores each round and recommends at the cap', () => {
  succeeds('next', fullRounds(...Array(2).fill([['medium', 'fix', 1]])), ['review: round 3', '- a.ts: simplicity, correctness, security']);
  succeeds('next', fullRounds(
    [['high', 'fix', 2], ['medium', 'fix', 4], ['low', 'fix', 5]],
    [['medium', 'fix', 1], ['low', 'reject', 1]],
    [['medium', 'fix', 1], ['low', 'fix', 1]],
  ), [
    'stop: cap after round 3',
    'R1: 2 high, 4 medium, 5 low, 0 rejected, yield 37',
    'R2: 0 high, 1 medium, 0 low, 1 rejected, yield 3',
    'R3: 0 high, 1 medium, 1 low, 0 rejected, yield 4',
    'recommendation: stop (diminishing returns from round 2)',
  ]);
});

test('the recommendation depends on a high fix, the minimum yield, and the rejection count', () => {
  const start = Array(2).fill([['medium', 'fix', 1]]);
  const recommendation = (...last) => run('next', fullRounds(...start, last)).out.at(-1);
  const CONTINUE = 'recommendation: continue (diminishing returns not reached)';
  const STOP = 'recommendation: stop (diminishing returns from round 1)';
  assert.equal(recommendation(['medium', 'fix', 1], ['low', 'fix', 2]), CONTINUE);
  assert.equal(recommendation(['medium', 'fix', 1], ['low', 'fix', 1]), STOP);
  assert.equal(recommendation(['medium', 'fix', 2], ['low', 'reject', 2]), CONTINUE);
  assert.equal(recommendation(['medium', 'fix', 2], ['low', 'reject', 3]), STOP);
  assert.equal(recommendation(['high', 'fix', 1], ['low', 'reject', 5]), CONTINUE);
  assert.equal(recommendation(['medium', 'fix', 2], ['low', 'escalate', 3]), CONTINUE);
});

test('next reports unread files and questions left at the cap', () => {
  const entries = fullRounds(...Array(3).fill([['medium', 'fix', 1]]))
    .filter((entry) => !(entry.round === 3 && entry.read && entry.dimension === 'security'));
  const { out } = run('next', [
    ...entries, marks(3, 'security', { unread: ['a.ts'] }), marks(3, 'security', { split: 'A1', files: ['a.ts'] }),
    marks(3, 'security', { unread: ['a.ts'] }),
    marks(3, 'correctness', { again: { 'a.ts:7': 'overflow?' } }),
  ]);
  assert.deepEqual(out.slice(-2), ['unread: a.ts (security)', 'open question: a.ts:7 (correctness) — overflow?']);
});

test('equivalent paths, single-line ranges, and a byte order mark are accepted', () => {
  const [targets, ...rest] = [
    { targets: ['a.ts'] }, shard(1, 'A', './a.ts'), ...readAll(1, ['./a.ts:1-1', 'a.ts:2-end']),
    marks(1, 'security', { again: { './a.ts:4': 'overflow?' } }),
  ];
  succeeds('next', [`\uFEFF${JSON.stringify(targets)}`, ...rest],
    ['review: round 2', '- a.ts: security', 'open question: a.ts:4 (security) — overflow?']);
});

test('malformed records are rejected with every faulty line named', () => {
  failsWith('next', [
    '{"targets": ["a.ts"]', '[]', { round: 1 }, { round: 1, shard: 'A', files: [] }, { round: 0, dimension: 'design', read: 'a.ts' },
    { round: 1, dimension: 'security', serverity: 'high', location: 'a.ts:1', summary: 'x', verdict: 'fix' },
    marks(1, 'security', { again: { 'a.ts': 'no line' } }), marks(1, 'security', { read: ['a.ts:9-3'] }),
  ],
  /line 1: not valid JSON/, /line 2: expected an object/, /line 3: expected an object/, /line 4: "files" must be a non-empty list/,
  /line 5: "round" must be .*; "dimension" must be .*; "read" must be/,
  /line 6: "severity" is missing; "serverity" does not belong in a verdict entry/,
  /line 7: "again" must be/, /line 8: a\.ts:9-3 is not a valid line range/);
  for (const range of ['a.ts:9-3', 'a.ts:0-5']) {
    failsWith('next', [...reviewed, finding(1, 'high', 'fix', { affects: { [range]: 'all' } })], /line 6: a\.ts:\d-\d is not a valid line range/);
  }
  failsWith('next', [''], /no targets/, /no shards/);
  failsWith('next', [finding(1, 'medium', 'reject'), finding(1, 'medium', 'reject', { reason: 'style', affects: {} }), finding(1, 'low', 'fix', { ruling: 'yes' })],
    /line 1: "reason" is missing/, /line 2: "affects" does not belong/, /line 3: "ruling" does not belong/);
  for (const dimensions of [['correctnes'], []]) {
    failsWith('next', [...reviewed, finding(1, 'medium', 'fix', { affects: { 'a.ts': dimensions } })], /line 6: "affects" must be/);
  }
  failsWith('next', [rating(1, 'a.ts:1-9', { size: 'long' })], /line 1: "rating" must be .*without a line range; "met" must be .* with conditions from abstraction/);
  failsWith('plan', setup, /usage/);
});

test('names cannot forge output lines or pass for a line range', () => {
  const entriesWith = (text) => [
    { targets: [text] }, finding(1, 'high', 'fix', { affects: { [text]: 'all' } }), marks(1, 'security', { again: { 'a.ts:1': text } }),
    rating(1, 'a.ts', { nesting: text }),
  ];
  for (const entry of ['\n', '\u2028', '\u2029'].flatMap((end) => entriesWith(`a.ts${end}stop: clear after round 1`))) {
    const { status, out, errors } = run('next', [...reviewed, entry]);
    assert.deepEqual({ status, out, count: errors.length }, { status: 1, out: [''], count: 1 });
    assert.match(errors[0], /^error: line 6: .*one line/);
  }
  failsWith('check-shards', [{ targets: ['a.ts', 'a.ts:1-end'] }], /line 1: "targets" must be .*without a line range/);
});

test('a base that git would read as an option is rejected', () => {
  failsWith('check-shards', [{ targets: ['a.ts'], base: '--output=x' }, shard(1, 'A', 'a.ts')], /"base" must be a git ref/);
});

test('the entries documented in SKILL.md and the references are valid', () => {
  const read = (path) => readFileSync(fileURLToPath(new URL(`../skills/triple-threat/${path}`, import.meta.url)), 'utf8');
  const example = (path) => {
    const text = read(path);
    return /```json\r?\n([\s\S]*?)```/.exec(text)[1].trim().split('\n').map((line) => line.trim());
  };
  const documented = example('SKILL.md');
  const others = ['simplicity', 'correctness'].map((dimension) => marks(1, dimension, { read: ['src/a.ts', 'src/b.ts'] }));
  const splitReturned = marks(1, 'security', { read: ['src/b.ts:401-end'] });
  const expected = [
    'review: round 2', '- src/a.ts:5-48: simplicity, correctness', '- src/a.ts: security',
    'open question: src/a.ts:40 (security) — <open question>',
  ];
  succeeds('next', [...documented, ...others, splitReturned], expected);
  const [reviewerLine] = example('references/reviewer-rules.md');
  assert.deepEqual(Object.keys(JSON.parse(reviewerLine)), Object.keys(JSON.parse(documented[3])));

  const ratingRules = 'references/rating.md';
  const conditions = [...read(ratingRules).matchAll(/^- `(.+?)`:/gm)].map(([, name]) => [name, 'evidence']);
  assert.equal(conditions.length, 10);
  succeeds('next', [...reviewed, ...example(ratingRules), rating(1, 'a.ts', Object.fromEntries(conditions))], ['stop: clear after round 1']);
});
