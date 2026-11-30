import { isIgnorableLyricLine } from './lyric-follow';

export function resolveFollowLine(lines: string[], clickedIndex: number): number | null {
  if (lines.length === 0) return null;
  const index = Math.max(0, Math.min(lines.length - 1, Math.trunc(clickedIndex)));
  if (!isIgnorableLyricLine(lines[index])) return index;
  for (let next = index + 1; next < lines.length; next++) {
    if (!isIgnorableLyricLine(lines[next])) return next;
  }
  for (let previous = index - 1; previous >= 0; previous--) {
    if (!isIgnorableLyricLine(lines[previous])) return previous;
  }
  return null;
}
