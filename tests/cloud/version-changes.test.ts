import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VERSION_CHANGE_LIMIT, versionChangeSet, versionTitle, validateVersionModel, validateVersionPrompts, validateVersionSummary,
} from '../../shared/version-changes.ts';

const file = (path: string, sha256: string) => ({ path, sha256 });

test('a change manifest compares complete snapshots and classifies source, media and status', () => {
  const changes = versionChangeSet([
    file('index.html', 'a'), file('assets/old.mp4', 'b'), file('assets/same.wav', 'c'), file('note.txt', 'd'),
  ], [
    file('index.html', 'z'), file('assets/new.mp4', 'e'), file('assets/same.wav', 'c'), file('compositions/scene.html', 'f'),
  ]);
  assert.deepEqual(changes.files, [
    { path: 'compositions/scene.html', status: 'added' },
    { path: 'index.html', status: 'modified' },
    { path: 'note.txt', status: 'deleted' },
  ]);
  assert.deepEqual(changes.media, [
    { path: 'assets/new.mp4', status: 'added' },
    { path: 'assets/old.mp4', status: 'deleted' },
  ]);
  assert.equal(changes.truncated, undefined);
});

test('an unchanged snapshot yields an empty manifest, and a long one is bounded and marked', () => {
  assert.deepEqual(versionChangeSet([file('index.html', 'a')], [file('index.html', 'a')]), { files: [], media: [] });
  const many = Array.from({ length: VERSION_CHANGE_LIMIT + 5 }, (_item, index) => file(`file-${index}.txt`, 'x'));
  const changes = versionChangeSet([], many);
  assert.equal(changes.files.length, VERSION_CHANGE_LIMIT);
  assert.equal(changes.truncated, true);
  assert.equal(changes.media.length, 0);
});

test('prompts are kept verbatim and ordered; invalid provenance is refused', () => {
  assert.deepEqual(validateVersionPrompts(['  make the intro shorter  ', 'and louder']), ['make the intro shorter', 'and louder']);
  assert.equal(validateVersionPrompts(undefined), undefined);
  for (const value of [[], [''], ['x'.repeat(4001)], Array(11).fill('ok'), 'not-an-array', [42]]) {
    assert.throws(() => validateVersionPrompts(value as unknown), /prompt/i);
  }
  assert.equal(validateVersionModel('claude-opus-5-5'), 'claude-opus-5-5');
  for (const value of ['', 'x'.repeat(121), 42]) assert.throws(() => validateVersionModel(value as unknown), /model/);
  assert.equal(validateVersionSummary('  '), undefined);
  assert.throws(() => validateVersionSummary('x'.repeat(301)), /summary/);
  assert.equal(versionTitle(['make the intro shorter']), 'make the intro shorter');
  assert.equal(versionTitle(undefined), undefined);
  assert.equal(versionTitle(['  ']), undefined);
  assert.equal(versionTitle(['  make   the  intro ']), 'make the intro');
});
