/**
 * Alinea una transcripción reciente con las líneas de una canción.
 * Puro: sin DOM, sin micrófono, para poder testearlo con una transcripción simulada.
 */

export const DEFAULT_MIN_CONFIDENCE = 0.62;
export const DEFAULT_HIGH_CONFIDENCE = 0.84;
/** Cuántas palabras recientes se alinean contra la letra. */
export const ALIGN_WINDOW_WORDS = 12;
export const FORWARD_DISTANCE_PENALTY = 0.02;
export const BACKWARD_PENALTY = 0.10;

/** Puntajes del alineamiento local (palabra reconocida vs. palabra de la letra). */
export const SCORE_EXACT_INFORMATIVE = 2;
export const SCORE_FUZZY_INFORMATIVE = 1.4;
export const SCORE_EXACT_STOPWORD = 0.5;
export const SCORE_FUZZY_STOPWORD = 0.3;
export const SCORE_MISMATCH = -0.6;
export const SCORE_GAP = -0.5;

/** Misses (ventanas sin coincidencia) para ampliar la búsqueda. */
export const LOST_STAGE_1_MISSES = 2;
export const LOST_STAGE_2_MISSES = 4;
/** Rango de líneas (respecto de la actual) permitido en cada etapa. */
export const STAGE_0_MAX_FORWARD = 6;
export const STAGE_1_MAX_BACKWARD = 4;
export const STAGE_1_MAX_FORWARD = 20;
/** Con al menos este número de misses, una coincidencia muy clara puede saltar lejos. */
export const STRONG_JUMP_MIN_MISSES = 1;
export const STRONG_JUMP_MIN_INFORMATIVE = 3;
export const STRONG_JUMP_MIN_MATCHED = 4;

/** Prior temporal: segundos que se supone que dura una línea cantada. */
export const SECONDS_PER_LINE = 4;
export const TIME_PRIOR_WEIGHT = 0.05;
export const TIME_PRIOR_MAX_LINES = 2;

const STOPWORDS = new Set([
  'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas', 'de', 'del', 'al', 'y', 'o', 'u',
  'que', 'en', 'con', 'por', 'se', 'su', 'sus', 'mi', 'tu', 'te', 'me', 'lo', 'le', 'les',
  'es', 'ya', 'muy', 'mas', 'no', 'si', 'tan', 'como', 'para', 'cuando', 'donde', 'a', 'sin',
  'the', 'and', 'or', 'of', 'to', 'in', 'on', 'my', 'me', 'it', 'you', 'your', 'that', 'this',
  'for', 'with', 'is', 'are', 'was', 'be', 'as', 'at', 'from', 'but', 'not', 'so', 'if', 'we',
  'i', 'am', 'oh',
]);

const SECTION_LINE =
  /^(?:intro|outro|instrumental|solo|riff|interludio|interlude|puente|coro|estribillo|verso|estrofa|pre coro|precoro|verse|chorus|bridge|pre chorus|prechorus|tab)(?:\s+\d+)?$/;

const CHORD_PATTERN =
  /^[a-g](?:#|b)?(?:m|maj|min|dim|aug|sus|add)?\d{0,2}(?:sus\d?|add\d{0,2}|maj\d{0,2}|m)?(?:\/[a-g](?:#|b)?)?$/;

export interface AlignOptions {
  transcript: string;
  lines: string[];
  /** Línea que estamos siguiendo. Null si todavía no hay ancla. */
  currentIndex: number | null;
  windowWords?: number;
  language?: string;
  sequential?: boolean;
  minConfidence?: number;
  highConfidence?: number;
  misses?: number;
  /** Ms desde la última línea confirmada. Si falta, no se aplica prior temporal. */
  elapsedMsSinceConfirm?: number;
}

export interface AlignResult {
  /** Línea a mostrar. Si no hay que moverse, se conserva currentIndex (puede ser null). */
  lineIndex: number | null;
  confidence: number;
  moved: boolean;
  heard?: boolean;
  lost?: boolean;
}

interface StreamToken {
  lineIndex: number;
  key: string;
}

interface WindowWord {
  key: string;
  informative: boolean;
}

interface EndCandidate {
  score: number;
  endToken: number;
  endLine: number;
  matched: number;
  informative: number;
}

export function normalizeForMatch(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['’´`]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Pliegue fonético conservador para español, aplicado a letra y transcripción:
 * b/v, s/z/c(e,i), c/qu → k, ll → y, h muda. "ch" se conserva.
 */
export function phoneticFold(token: string): string {
  const folded = token
    .replace(/ch/g, '#')
    .replace(/ll/g, 'y')
    .replace(/qu/g, 'k')
    .replace(/c(?=[ei])/g, 's')
    .replace(/c/g, 'k')
    .replace(/z/g, 's')
    .replace(/v/g, 'b')
    .replace(/h/g, '')
    .replace(/#/g, 'ch');
  return folded || token;
}

export function isIgnorableLyricLine(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (isTabLine(trimmed)) return true;
  if (/^\[.*\]$/.test(trimmed)) return true;
  if (/^\([^)]*\)$/.test(trimmed) && /intro|outro|solo|instrumental|riff|puente|coro|verso|bridge|chorus|verse|estribillo/i.test(trimmed)) {
    return true;
  }
  const normalized = normalizeForMatch(trimmed);
  if (!normalized) return true;
  if (SECTION_LINE.test(normalized)) return true;
  const rawTokens = trimmed.split(/\s+/);
  return rawTokens.length > 0 && rawTokens.every((token) => isChordToken(token));
}

export function fuzzyTokenEqual(a: string, b: string): boolean {
  if (a === b) return true;
  const minLen = Math.min(a.length, b.length);
  const maxLen = Math.max(a.length, b.length);
  if (minLen < 4) return false;
  const maxEdits = maxLen >= 7 ? 2 : 1;
  if (Math.abs(a.length - b.length) <= maxEdits && levenshteinAtMost(a, b, maxEdits)) return true;
  return minLen >= 5 && Math.abs(a.length - b.length) <= 2 && (a.startsWith(b) || b.startsWith(a));
}

const EN_VARIANTS: Record<string, string> = {
  im: 'i am', youre: 'you are', theyre: 'they are', dont: 'do not',
  cant: 'cannot', wont: 'will not', ive: 'i have', gonna: 'going to', wanna: 'want to',
};

export function alignLyrics({
  transcript,
  lines,
  currentIndex,
  windowWords = ALIGN_WINDOW_WORDS,
  language, sequential = false,
  minConfidence = DEFAULT_MIN_CONFIDENCE,
  highConfidence = DEFAULT_HIGH_CONFIDENCE,
  misses = 0,
  elapsedMsSinceConfirm,
}: AlignOptions): AlignResult {
  const english = language?.toLowerCase().startsWith('en') ?? false;
  const fold = english ? (word: string) => word : phoneticFold;
  const normalize = (text: string) => {
    const words = normalizeForMatch(text);
    return english ? words.replace(/\b(im|youre|theyre|dont|cant|wont|ive|gonna|wanna)\b/g,
      word => EN_VARIANTS[word] ?? word) : words.replace(/\bpa\b/g, 'para');
  };
  const stream = buildStream(lines, normalize, fold);
  const words: WindowWord[] = normalize(transcript)
    .split(' ')
    .filter(Boolean)
    .slice(-windowWords)
    .map((word) => ({ key: fold(word), informative: isInformative(word) }));
  const stay = (confidence: number, heard = false, lost = false): AlignResult => ({
    lineIndex: currentIndex,
    confidence,
    moved: false,
    heard,
    lost,
  });

  if (words.length === 0 || stream.length === 0) return stay(0);

  // Normal tracking compares only the current and next singable line.
  const next = sequential && currentIndex !== null
    ? stream.find(token => token.lineIndex > currentIndex)?.lineIndex ?? currentIndex : null;
  if (sequential && words.length === 1 && words[0].informative) {
    const index = next ?? stream[0].lineIndex;
    if (index !== currentIndex && normalize(lines[index]) === normalize(transcript)) {
      return { lineIndex: index, confidence: 1, moved: true, heard: true, lost: false };
    }
  }
  if (words.length < 2) return stay(0);
  // Once anchored the DP only needs the recent lyric context plus the next singable line.
  const end = next === null ? -1 : stream.findIndex(token => token.lineIndex > next);
  const upper = end < 0 ? stream.length : end;
  const currentStart = currentIndex === null ? 0 : stream.findIndex(token => token.lineIndex === currentIndex);
  const relevant = next === null ? stream : stream.slice(Math.max(0, currentStart - windowWords), upper);
  const candidates = alignWindow(words, relevant).filter(candidate => next === null ||
    candidate.endLine === currentIndex || candidate.endLine === next);

  if (currentIndex == null) {
    let opening: EndCandidate | null = null;
    for (const candidate of candidates) {
      if (!opening || candidate.score > opening.score + 1e-4 ||
        (Math.abs(candidate.score - opening.score) <= 1e-4 && candidate.endToken < opening.endToken)) {
        opening = candidate;
      }
    }
    if (!opening || opening.score < minConfidence) return stay(opening?.score ?? 0, true, true);
    return { lineIndex: opening.endLine, confidence: opening.score, moved: true, heard: true, lost: false };
  }

  // Prefer a normal match. Only a lost tracker may skip ahead on fresh, unambiguous evidence.
  if (next !== null && lostStage(misses) > 0 && !candidates.some(candidate => candidate.score >= minConfidence)) {
    const recovered = recoverNearbyLine(words, stream, currentIndex, next);
    if (recovered !== null) return { lineIndex: recovered, confidence: 1, moved: true, heard: true, lost: false };
  }
  const stage = lostStage(misses);
  const expected = elapsedMsSinceConfirm == null
    ? null
    : Math.min(TIME_PRIOR_MAX_LINES, Math.max(0, elapsedMsSinceConfirm) / (SECONDS_PER_LINE * 1000));
  const cost = (d: number) => {
    if (d < 0) return BACKWARD_PENALTY;
    const base = FORWARD_DISTANCE_PENALTY * Math.max(0, d - 1);
    return expected == null ? base : base + TIME_PRIOR_WEIGHT * Math.min(Math.abs(d - expected), TIME_PRIOR_MAX_LINES + 1);
  };
  const adjusted = (candidate: EndCandidate) => candidate.score - cost(candidate.endLine - currentIndex);
  const forwardRank = (candidate: EndCandidate) => {
    const d = candidate.endLine - currentIndex;
    return d >= 0 ? d : 10_000 - d;
  };

  const current = candidates.find((candidate) => candidate.endLine === currentIndex);
  const confidence = Math.max(0, ...candidates.map((candidate) => candidate.score));
  const eligible = candidates.filter((candidate) => {
    const d = candidate.endLine - currentIndex;
    if (stage === 2) return true;
    if (stage === 1 ? d >= -STAGE_1_MAX_BACKWARD && d <= STAGE_1_MAX_FORWARD : d >= 0 && d <= STAGE_0_MAX_FORWARD) return true;
    return misses >= STRONG_JUMP_MIN_MISSES &&
      candidate.informative >= STRONG_JUMP_MIN_INFORMATIVE &&
      candidate.matched >= STRONG_JUMP_MIN_MATCHED &&
      candidate.score >= highConfidence;
  });
  eligible.sort((a, b) => adjusted(b) - adjusted(a) || forwardRank(a) - forwardRank(b));
  const chosen = eligible[0];
  if (!chosen) return stay(confidence, true, true);

  const d = chosen.endLine - currentIndex;
  const required = Math.min(highConfidence + 0.05, minConfidence + (d >= 0 && d <= 2 ? 0 : d <= 6 && d >= 3 ? 0.04 : 0.12));
  const currentConfident = current != null && current.score >= minConfidence;
  const margin = d === 1 ? 0.04 : 0.08;
  if (chosen.score < required || (currentConfident && d !== 0 && adjusted(chosen) < adjusted(current) + margin)) {
    // Si seguimos coincidiendo con la línea actual no estamos perdidos, solo no hay motivo para movernos.
    return currentConfident ? stay(current.score, true, false) : stay(confidence, true, true);
  }
  if (d === 0) return stay(chosen.score, true, false);
  return { lineIndex: chosen.endLine, confidence: chosen.score, moved: true, heard: true, lost: false };
}

/** Skip at most two missed lyrics, and never choose between repeated phrases. */
function recoverNearbyLine(words: WindowWord[], stream: StreamToken[], current: number, next: number): number | null {
  // Use the shortest recent suffix with three distinct informative words. Old interim text
  // cannot anchor a jump, and repeated filler cannot manufacture evidence.
  const distinct = new Set<string>();
  let start = words.length;
  while (start > 0 && distinct.size < 3) {
    const word = words[--start];
    if (word.informative) distinct.add(word.key);
  }
  if (distinct.size < 3) return null;
  const phrase = words.slice(start);
  let match: number | null = null;
  let ordinal = 0;
  for (let i = 0; i <= stream.length - phrase.length; i++) {
    const line = stream[i].lineIndex;
    if (line > current && stream[i - 1]?.lineIndex !== line) ordinal++;
    if (stream[i + phrase.length - 1].lineIndex !== line ||
      !phrase.every((word, j) => word.key === stream[i + j].key)) continue;
    // Even an occurrence outside the recovery horizon makes this phrase ambiguous.
    if (line <= next || ordinal > 3 || (match !== null && match !== line)) return null;
    match = line;
  }
  return match;
}

export function lostStage(misses: number): 0 | 1 | 2 {
  return misses < LOST_STAGE_1_MISSES ? 0 : misses < LOST_STAGE_2_MISSES ? 1 : 2;
}

/** Contador de misses tras un resultado de alineación. */
export function updateMisses(misses: number, result: AlignResult): number {
  if (result.moved || (result.heard && !result.lost)) return 0;
  if (result.lost) return misses + 1;
  return misses;
}

export interface FollowTranscriptOptions extends Partial<Omit<AlignOptions, 'transcript' | 'lines' | 'currentIndex' | 'elapsedMsSinceConfirm'>> {
  /** Si se pasa, simula el tiempo entre snapshots para activar el prior temporal. */
  snapshotIntervalMs?: number;
}

/** Each snapshot is the transcript the recognizer currently exposes (it grows, and may reset). */
export function followTranscript(
  snapshots: string[],
  lines: string[],
  options?: FollowTranscriptOptions,
): AlignResult[] {
  const { snapshotIntervalMs, ...alignOptions } = options ?? {};
  let currentIndex: number | null = null;
  let misses = alignOptions.misses ?? 0;
  let lastConfirm = 0;
  return snapshots.map((transcript, step) => {
    const result = alignLyrics({
      ...alignOptions,
      transcript,
      lines,
      currentIndex,
      misses,
      elapsedMsSinceConfirm: snapshotIntervalMs == null ? undefined : (step - lastConfirm) * snapshotIntervalMs,
    });
    currentIndex = result.lineIndex;
    if (result.moved || (result.heard && !result.lost)) lastConfirm = step;
    misses = updateMisses(misses, result);
    return result;
  });
}

function buildStream(lines: string[], normalize: (text: string) => string, fold: (word: string) => string): StreamToken[] {
  const stream: StreamToken[] = [];
  lines.forEach((line, lineIndex) => {
    if (isIgnorableLyricLine(line)) return;
    for (const token of normalize(line).split(' ')) {
      if (token) stream.push({ lineIndex, key: fold(token) });
    }
  });
  return stream;
}

function wordMax(word: WindowWord): number {
  return word.informative ? SCORE_EXACT_INFORMATIVE : SCORE_EXACT_STOPWORD;
}

function pairScore(word: WindowWord, token: StreamToken): number {
  if (word.key === token.key) return wordMax(word);
  if (fuzzyTokenEqual(word.key, token.key)) {
    return word.informative ? SCORE_FUZZY_INFORMATIVE : SCORE_FUZZY_STOPWORD;
  }
  return SCORE_MISMATCH;
}

/**
 * Alineamiento local (Smith-Waterman) de la secuencia de palabras reconocidas contra el flujo
 * continuo de palabras de la letra. Devuelve, por cada línea donde puede terminar la ventana,
 * el mejor candidato (confianza = puntaje / puntaje máximo posible).
 */
function alignWindow(words: WindowWord[], stream: StreamToken[]): EndCandidate[] {
  const n = stream.length;
  const maxScore = words.reduce((sum, word) => sum + wordMax(word), 0);
  let prevH = new Float64Array(n + 1);
  let prevI = new Int16Array(n + 1);
  let prevM = new Int16Array(n + 1);
  let prevBad = new Uint8Array(n + 1);

  for (const word of words) {
    const curH = new Float64Array(n + 1);
    const curI = new Int16Array(n + 1);
    const curM = new Int16Array(n + 1);
    const curBad = new Uint8Array(n + 1);
    for (let j = 1; j <= n; j++) {
      const pair = pairScore(word, stream[j - 1]);
      const matched = pair > 0;
      let best = 0;
      let inf = 0;
      let mat = 0;
      let bad = 0;
      const diag = prevH[j - 1] + pair;
      if (diag > best) {
        best = diag;
        inf = prevI[j - 1] + (matched && word.informative ? 1 : 0);
        mat = prevM[j - 1] + (matched ? 1 : 0);
        bad = matched ? 0 : 1;
      }
      const up = prevH[j] + SCORE_GAP;
      if (up > best) {
        best = up;
        inf = prevI[j];
        mat = prevM[j];
        bad = prevBad[j];
      }
      const left = curH[j - 1] + SCORE_GAP;
      if (left > best) {
        best = left;
        inf = curI[j - 1];
        mat = curM[j - 1];
        bad = 1;
      }
      curH[j] = best;
      curI[j] = inf;
      curM[j] = mat;
      curBad[j] = bad;
    }
    prevBad = curBad;
    prevH = curH;
    prevI = curI;
    prevM = curM;
  }

  const perLine = new Map<number, EndCandidate>();
  for (let j = 1; j <= n; j++) {
    // Un final alcanzado por salto o por palabra no coincidente no es una posición real.
    if (prevBad[j] || prevM[j] < 2 || prevI[j] < 1 || prevH[j] <= 0) continue;
    const score = Math.min(1, prevH[j] / maxScore);
    const lineIndex = stream[j - 1].lineIndex;
    const existing = perLine.get(lineIndex);
    if (!existing || score >= existing.score) {
      perLine.set(lineIndex, {
        score,
        endToken: j - 1,
        endLine: lineIndex,
        matched: prevM[j],
        informative: prevI[j],
      });
    }
  }
  return [...perLine.values()];
}

function isInformative(token: string): boolean {
  return token.length > 2 && !STOPWORDS.has(token);
}

function isTabLine(raw: string): boolean {
  return /\|[-—~xX0-9hpb/\\]{2,}/.test(raw) || /^[a-g](?:#|b)?\|/i.test(raw.trim());
}

function isChordToken(token: string): boolean {
  const lowered = token.trim().toLowerCase().replace(/♭/g, 'b').replace(/♯/g, '#');
  if (!lowered) return true;
  if (lowered === 'nc' || lowered === 'n.c.' || lowered === 'n.c' || lowered === '%') return true;
  const stripped = lowered.replace(/^[([|{]+/, '').replace(/[)\]}|.,:;*]+$/g, '');
  if (!stripped) return true;
  if (/^[x×]\d+$/.test(stripped)) return true;
  if (/^[-–—|/\\]+$/.test(stripped)) return true;
  return CHORD_PATTERN.test(stripped);
}

function levenshteinAtMost(a: string, b: string, max: number): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > max) return false;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    let rowMin = current[0];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const value = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
      current[j] = value;
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > max) return false;
    previous = current;
  }
  return previous[b.length] <= max;
}
