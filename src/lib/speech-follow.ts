import { fuzzyTokenEqual, normalizeForMatch, phoneticFold } from '@/lib/lyric-follow';

export const SPEECH_UNSUPPORTED_MESSAGE =
  'Tu navegador no puede seguir la canción por la voz. Probá con Chrome, Edge o Safari, en HTTPS o en localhost.';

export const SPEECH_DENIED_MESSAGE =
  'No pudimos usar el micrófono. Habilitá el permiso en el navegador y volvé a intentar el seguimiento por audio.';

export const SPEECH_INSECURE_MESSAGE =
  'El navegador bloqueó el micrófono. El seguimiento por audio necesita HTTPS o localhost, y permiso para grabar.';

export const SPEECH_NETWORK_MESSAGE =
  'No se pudo conectar el reconocimiento de voz. Revisá la conexión y volvé a iniciar el micrófono.';

export const SPEECH_NO_MIC_MESSAGE =
  'No encontramos un micrófono disponible para el seguimiento por audio.';

export const SPEECH_LANGUAGE_MESSAGE =
  'Este navegador no puede reconocer el idioma de la canción para el seguimiento por audio.';

const FATAL_SPEECH_ERRORS = new Set([
  'not-allowed',
  'service-not-allowed',
  'audio-capture',
  'aborted',
  'language-not-supported',
]);

const ES_HINTS = new Set([
  'que', 'el', 'la', 'los', 'las', 'una', 'del', 'por', 'con', 'como', 'para', 'sus',
  'pero', 'yo', 'eres', 'quiero', 'sin', 'mis', 'cuando', 'esto', 'esta', 'hay', 'porque',
]);

const EN_HINTS = new Set([
  'i', 'we', 'is', 'love', 'meant', 'never', 'will', 'and', 'the', 'you', 'your', 'that', 'with', 'this', 'have', 'from', 'was', 'are', 'my',
]);

export function shouldRestartAfterSpeechError(code: string): boolean {
  return !FATAL_SPEECH_ERRORS.has(code);
}

export function messageForSpeechError(code: string): string {
  if (code === 'network') return SPEECH_NETWORK_MESSAGE;
  if (code === 'not-allowed') return SPEECH_DENIED_MESSAGE;
  if (code === 'service-not-allowed') return SPEECH_INSECURE_MESSAGE;
  if (code === 'audio-capture') return SPEECH_NO_MIC_MESSAGE;
  if (code === 'language-not-supported') return SPEECH_LANGUAGE_MESSAGE;
  return SPEECH_UNSUPPORTED_MESSAGE;
}

/**
 * es-AR por defecto. Si la canción trae idioma, se usa ese.
 * Si no hay campo, se estima con la letra (las demos en inglés no deberían forzar es-AR).
 */
export function inferRecognitionLang(input: {
  language?: string | null;
  lyrics?: string | null;
}): string {
  const explicit = input.language?.trim();
  if (explicit) return canonicalizeLang(explicit);

  const tokens = normalizeForMatch(input.lyrics ?? '').split(' ').filter(Boolean);
  if (tokens.length < 2) return 'es-AR';

  let spanish = 0;
  let english = 0;
  for (const token of tokens) {
    if (ES_HINTS.has(token)) spanish += 1;
    if (EN_HINTS.has(token)) english += 1;
  }
  if (english >= 2 && english > spanish + 1) return 'en-US';
  return 'es-AR';
}

function canonicalizeLang(lang: string): string {
  const lower = lang.trim().toLowerCase().replace(/_/g, '-');
  if (['es', 'spa', 'spanish', 'espanol', 'español'].includes(lower)) return 'es-AR';
  if (['en', 'english', 'ingles', 'inglés'].includes(lower)) return 'en-US';
  if (['pt', 'portuguese', 'portugues', 'português'].includes(lower)) return 'pt-BR';

  const parts = lower.split('-').filter(Boolean);
  if (parts.length >= 2 && /^[a-z]{2,3}$/.test(parts[0]) && /^[a-z0-9]{2,8}$/.test(parts[1])) {
    return `${parts[0]}-${parts[1].toUpperCase()}`;
  }
  return 'es-AR';
}

/** Palabras recientes que se mandan al alineador. */
export const RECOGNITION_WINDOW_WORDS = 12;
/** Mínimo de coincidencia posicional para considerar que un resultado reescribe al anterior. */
export const REWRITE_MIN_OVERLAP = 0.6;
/** Segundos sin eventos del reconocedor antes de reiniciarlo. */
export const WATCHDOG_STALL_MS = 12_000;
export const WATCHDOG_CHECK_MS = 3_000;
export const RESTART_DELAY_MS = 350;
export const RESTART_DELAY_NETWORK_MS = 1_200;
export const MAX_START_RETRIES = 3;
/** Un miss como mucho cada tanto, aunque Chrome mande muchos interinos por segundo. */
export const MISS_MIN_INTERVAL_MS = 700;

const sameWord = (a: string, b: string) =>
  a === b || fuzzyTokenEqual(phoneticFold(a), phoneticFold(b));

function samePrefixCount(a: string[], b: string[]): number {
  const limit = Math.min(a.length, b.length);
  let count = 0;
  for (let i = 0; i < limit; i++) if (sameWord(a[i], b[i])) count += 1;
  return count;
}

/**
 * Junta los resultados de un evento (finales + interino actual, en orden) en una secuencia
 * limpia de palabras. Chrome repite o reescribe resultados: un resultado que extiende,
 * repite o corrige al anterior lo reemplaza o se descarta en vez de duplicarse.
 */
export function mergeRecognitionChunks(chunks: string[]): string[] {
  const segments: string[][] = [];
  for (const chunk of chunks) {
    const words = normalizeForMatch(chunk).split(' ').filter(Boolean);
    if (words.length === 0) continue;
    const last = segments[segments.length - 1];
    if (!last) {
      segments.push(words);
      continue;
    }
    // Repetición de la cola ya conocida.
    if (words.length <= last.length) {
      const tail = last.slice(last.length - words.length);
      if (tail.every((word, i) => sameWord(word, words[i]))) continue;
    }
    // Extensión o reescritura del resultado anterior (mismo comienzo).
    const minLen = Math.min(last.length, words.length);
    if (samePrefixCount(last, words) >= Math.max(1, Math.ceil(REWRITE_MIN_OVERLAP * minLen)) &&
      (minLen >= 2 || last.length === 1)) {
      if (words.length >= last.length) segments[segments.length - 1] = words;
      continue;
    }
    // Superposición cola/cabeza: el nuevo resultado arranca repitiendo las últimas palabras.
    let overlap = 0;
    for (let k = Math.min(last.length, words.length - 1); k >= 2; k--) {
      const tail = last.slice(last.length - k);
      if (tail.every((word, i) => sameWord(word, words[i]))) {
        overlap = k;
        break;
      }
    }
    segments.push(overlap > 0 ? words.slice(overlap) : words);
  }
  return segments.flat();
}

/** Ventana deslizante de las últimas `maxWords` palabras reconocidas, ya sin repeticiones de Chrome. */
export function buildTranscriptWindow(chunks: string[], maxWords = RECOGNITION_WINDOW_WORDS): string {
  return mergeRecognitionChunks(chunks).slice(-maxWords).join(' ');
}
