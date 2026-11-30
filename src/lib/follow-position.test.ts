import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alignLyrics } from './lyric-follow';
import { resolveFollowLine } from './follow-position';

test('normal line resolves to itself', () => {
  assert.equal(resolveFollowLine(['uno', 'dos'], 1), 1);
});

test('blank and section lines resolve to the next real line', () => {
  assert.equal(resolveFollowLine(['inicio', '', '[Coro]', 'sigue'], 1), 3);
  assert.equal(resolveFollowLine(['inicio', '[Coro]', 'sigue'], 1), 2);
});

test('ignorable line at the end falls back to the previous real line', () => {
  assert.equal(resolveFollowLine(['inicio', 'cierre', '[Outro]'], 2), 1);
});

test('indices are clamped to the available range', () => {
  assert.equal(resolveFollowLine(['uno', 'dos'], -10), 0);
  assert.equal(resolveFollowLine(['uno', 'dos'], 10), 1);
});

test('all ignorable lines resolve to null', () => {
  assert.equal(resolveFollowLine(['', '[Coro]', 'C G Am'], 1), null);
});

test('alignment continues from the manually selected repeated chorus', () => {
  const lines = ['inicio de la noche', 'te quiero ver', 'baila conmigo', 'te quiero ver', 'baila conmigo'];
  const resolved = resolveFollowLine(lines, 3);
  assert.equal(resolved, 3);
  const result = alignLyrics({ transcript: 'te quiero ver baila conmigo', lines, currentIndex: resolved });
  assert.equal(result.lineIndex, 4);
});
