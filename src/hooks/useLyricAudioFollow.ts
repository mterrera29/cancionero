'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { alignLyrics, lostStage, updateMisses } from '@/lib/lyric-follow';
import { resolveFollowLine } from '@/lib/follow-position';
import {
  MAX_START_RETRIES,
  MISS_MIN_INTERVAL_MS,
  RESTART_DELAY_MS,
  RESTART_DELAY_NETWORK_MS,
  WATCHDOG_CHECK_MS,
  WATCHDOG_STALL_MS,
  SPEECH_DENIED_MESSAGE,
  SPEECH_INSECURE_MESSAGE,
  SPEECH_UNSUPPORTED_MESSAGE,
  buildTranscriptWindow,
  messageForSpeechError,
  shouldRestartAfterSpeechError,
} from '@/lib/speech-follow';

const USER_SCROLL_HOLD_MS = 2800;

interface SpeechAlternative {
  transcript?: string;
}

interface SpeechResultLike {
  isFinal: boolean;
  0?: SpeechAlternative;
}

interface SpeechResultEventLike {
  resultIndex?: number;
  results: ArrayLike<SpeechResultLike>;
}

interface BrowserSpeechRecognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechResultEventLike) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  onstart?: (() => void) | null;
  onaudiostart?: (() => void) | null;
  onspeechstart?: (() => void) | null;
  start: () => void;
  abort: () => void;
}

type SpeechCtor = new () => BrowserSpeechRecognition;

function getSpeechCtor(): SpeechCtor | null {
  if (typeof window === 'undefined') return null;
  const host = window as Window & {
    SpeechRecognition?: SpeechCtor;
    webkitSpeechRecognition?: SpeechCtor;
  };
  return host.SpeechRecognition ?? host.webkitSpeechRecognition ?? null;
}

function chunksFromEvent(event: SpeechResultEventLike): string[] {
  const chunks: string[] = [];
  // Older final segments cannot change; only keep a little overlap for line boundaries.
  for (let index = Math.max(0, (event.resultIndex ?? event.results.length - 1) - 2); index < event.results.length; index++) {
    const piece = event.results[index]?.[0]?.transcript;
    if (piece) chunks.push(piece);
  }
  return chunks;
}

export function useLyricAudioFollow(text: string, lang: string) {
  const [searching, setSearching] = useState(false);
  const [listening, setListening] = useState(false);
  const [started, setStarted] = useState(false);
  const [paused, setPaused] = useState(false);
  const [held, setHeld] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lineIndex, setLineIndex] = useState<number | null>(null);
  const [frozenLine, setFrozenLine] = useState<number | null>(null);
  const [trackedText, setTrackedText] = useState(text);

  const textRef = useRef(text);
  const langRef = useRef(lang);
  const activeRef = useRef(false);
  const pausedRef = useRef(false);
  const currentRef = useRef<number | null>(null);
  const missesRef = useRef(0);
  const lineIndexRef = useRef<number | null>(null);
  const recRef = useRef<BrowserSpeechRecognition | null>(null);
  const restartTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const networkFailures = useRef(0);
  const lastErrorRef = useRef<string | null>(null);
  const openSessionRef = useRef<(Ctor: SpeechCtor, attempt?: number) => void>(() => {});
  const skipRestart = useRef(true);
  const lastActivityRef = useRef(0);
  const lastConfirmRef = useRef(0);
  const lastMissRef = useRef(0);
  const lastWindowRef = useRef('');
  const watchdogRef = useRef<ReturnType<typeof setInterval> | null>(null);

  if (text !== trackedText) {
    setTrackedText(text);
    setSearching(false);
    setLineIndex(null);
    setFrozenLine(null);
  }

  const following = listening && !paused && !held;
  const shownLine = !listening ? null : following ? lineIndex : frozenLine;

  const openSession = useCallback((Ctor: SpeechCtor, attempt = 0) => {
    if (restartTimer.current) {
      clearTimeout(restartTimer.current);
      restartTimer.current = null;
    }
    const previous = recRef.current;
    if (previous) {
      previous.onend = null;
      previous.onerror = null;
      previous.onresult = null;
      try { previous.abort(); } catch { /* already stopped */ }
    }

    // Sesión nueva: solo se vacía el buffer crudo. Línea actual y misses se conservan.
    lastWindowRef.current = '';
    lastActivityRef.current = Date.now();
    const rec = new Ctor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = langRef.current || 'es-AR';

    const touch = () => { lastActivityRef.current = Date.now(); };
    rec.onstart = () => { touch(); setStarted(true); };
    rec.onaudiostart = touch;
    rec.onspeechstart = touch;

    let lastSegment = -1;
    rec.onresult = (event) => {
      touch();
      lastErrorRef.current = null;
      networkFailures.current = 0;
      const transcript = buildTranscriptWindow(chunksFromEvent(event));
      const segment = event.results.length - 1;
      if (!transcript || (transcript === lastWindowRef.current && segment === lastSegment) || pausedRef.current) return;
      lastSegment = segment;
      lastWindowRef.current = transcript;
      const now = Date.now();
      const result = alignLyrics({
        transcript,
        lines: textRef.current.split('\n'),
        sequential: true,
        language: langRef.current,
        currentIndex: currentRef.current,
        misses: missesRef.current,
        elapsedMsSinceConfirm: currentRef.current == null ? undefined : now - lastConfirmRef.current,
      });
      if (result.moved || (result.heard && !result.lost)) lastConfirmRef.current = now;
      // Chrome manda muchos interinos por segundo: un miss como mucho cada MISS_MIN_INTERVAL_MS.
      if (result.lost && !result.moved) {
        if (now - lastMissRef.current >= MISS_MIN_INTERVAL_MS) {
          lastMissRef.current = now;
          missesRef.current = updateMisses(missesRef.current, result);
        }
      } else {
        missesRef.current = updateMisses(missesRef.current, result);
      }
      setSearching(lostStage(missesRef.current) > 0);
      if (result.moved && result.lineIndex != null) {
        const index = result.lineIndex;
        currentRef.current = index;
        lineIndexRef.current = result.lineIndex;
        setLineIndex(result.lineIndex);
      }
    };

    rec.onerror = (event) => {
      lastErrorRef.current = event.error;
      if (event.error === 'network') networkFailures.current += 1;
      if (shouldRestartAfterSpeechError(event.error) && networkFailures.current < MAX_START_RETRIES) return;
      activeRef.current = false;
      setListening(false);
      setError(messageForSpeechError(event.error));
    };

    rec.onend = () => {
      lastSegment = -1;
      touch();
      if (!activeRef.current) return;
      const delay = lastErrorRef.current === 'network' ? RESTART_DELAY_NETWORK_MS : RESTART_DELAY_MS;
      restartTimer.current = setTimeout(() => {
        if (!activeRef.current) return;
        try {
          rec.start();
        } catch {
          openSessionRef.current(Ctor);
        }
      }, delay);
    };

    recRef.current = rec;
    try {
      rec.start();
    } catch (err) {
      const name = err instanceof DOMException ? err.name : '';
      if (activeRef.current && attempt < MAX_START_RETRIES && name !== 'NotAllowedError' && name !== 'SecurityError') {
        restartTimer.current = setTimeout(() => {
          if (activeRef.current) openSessionRef.current(Ctor, attempt + 1);
        }, RESTART_DELAY_NETWORK_MS);
        return;
      }
      activeRef.current = false;
      setListening(false);
      if (name === 'NotAllowedError') setError(SPEECH_DENIED_MESSAGE);
      else if (name === 'SecurityError') setError(SPEECH_INSECURE_MESSAGE);
      else setError(SPEECH_UNSUPPORTED_MESSAGE);
    }
  }, []);

  useEffect(() => {
    textRef.current = text;
    currentRef.current = null;
    lastMissRef.current = 0;
    missesRef.current = 0;
    lineIndexRef.current = null;
  }, [text]);

  useEffect(() => {
    langRef.current = lang || 'es-AR';
  }, [lang]);

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  useEffect(() => {
    openSessionRef.current = openSession;
  }, [openSession]);

  useEffect(() => {
    if (skipRestart.current) {
      skipRestart.current = false;
      return;
    }
    if (!activeRef.current || !text.trim()) return;
    const Ctor = getSpeechCtor();
    if (Ctor) openSessionRef.current(Ctor);
  }, [text, lang]);

  useEffect(() => {
    if (!listening) return;
    lastActivityRef.current = Date.now();
    watchdogRef.current = setInterval(() => {
      if (!activeRef.current || pausedRef.current) return;
      if (Date.now() - lastActivityRef.current < WATCHDOG_STALL_MS) return;
      const Ctor = getSpeechCtor();
      if (Ctor) openSessionRef.current(Ctor);
    }, WATCHDOG_CHECK_MS);
    return () => {
      if (watchdogRef.current) clearInterval(watchdogRef.current);
      watchdogRef.current = null;
    };
  }, [listening]);

  useEffect(() => () => {
    activeRef.current = false;
    if (restartTimer.current) clearTimeout(restartTimer.current);
    if (holdTimer.current) clearTimeout(holdTimer.current);
    const rec = recRef.current;
    recRef.current = null;
    if (!rec) return;
    rec.onend = null;
    rec.onerror = null;
    rec.onresult = null;
    try { rec.abort(); } catch { /* ignore */ }
  }, []);

  const stop = useCallback(() => {
    activeRef.current = false;
    if (restartTimer.current) clearTimeout(restartTimer.current);
    if (holdTimer.current) clearTimeout(holdTimer.current);
    const rec = recRef.current;
    recRef.current = null;
    if (rec) {
      rec.onend = null;
      rec.onerror = null;
      rec.onresult = null;
      try { rec.abort(); } catch { /* ignore */ }
    }
    currentRef.current = null;
    lastMissRef.current = 0;
    missesRef.current = 0;
    lineIndexRef.current = null;
    setLineIndex(null);
    setFrozenLine(null);
    setListening(false);
    setSearching(false);
    setPaused(false);
    setHeld(false);
    setError(null);
  }, []);

  const toggleListening = useCallback(() => {
    if (activeRef.current) {
      stop();
      return;
    }
    const Ctor = getSpeechCtor();
    if (!Ctor) {
      setError(SPEECH_UNSUPPORTED_MESSAGE);
      return;
    }
    setError(null);
    setPaused(false);
    setHeld(false);
    setSearching(false);
    activeRef.current = true;
    lastMissRef.current = 0;
    missesRef.current = 0;
    lastConfirmRef.current = Date.now();
    currentRef.current = null;
    lineIndexRef.current = null;
    setLineIndex(null);
    setStarted(false);
    networkFailures.current = 0;
    setListening(true);
    openSession(Ctor);
  }, [openSession, stop]);

  const togglePaused = useCallback(() => {
    if (!activeRef.current) return;
    pausedRef.current = !pausedRef.current;
    setPaused(pausedRef.current);
    missesRef.current = 0;
    lastMissRef.current = 0;
    setSearching(false);
    setFrozenLine(lineIndexRef.current);
    setHeld(false);
    if (holdTimer.current) {
      clearTimeout(holdTimer.current);
      holdTimer.current = null;
    }
  }, []);

  const holdBriefly = useCallback(() => {
    if (!activeRef.current || pausedRef.current) return;
    setFrozenLine(lineIndexRef.current);
    setHeld(true);
    if (holdTimer.current) clearTimeout(holdTimer.current);
    holdTimer.current = setTimeout(() => {
      holdTimer.current = null;
      setHeld(false);
    }, USER_SCROLL_HOLD_MS);
  }, []);

  const seekTo = useCallback((index: number) => {
    if (!activeRef.current) return;
    const resolved = resolveFollowLine(textRef.current.split('\n'), index);
    if (resolved == null) return;
    currentRef.current = resolved;
    lastMissRef.current = 0;
    missesRef.current = 0;
    lastConfirmRef.current = Date.now();
    lastWindowRef.current = '';
    lineIndexRef.current = resolved;
    setLineIndex(resolved);
    setFrozenLine(resolved);
    setSearching(false);
    if (holdTimer.current) {
      clearTimeout(holdTimer.current);
      holdTimer.current = null;
    }
    setHeld(false);
    setPaused(false);
    pausedRef.current = false;
  }, []);

  return {
    searching,
    listening,
    started,
    paused,
    held,
    following,
    error,
    lineIndex: shownLine,
    toggleListening,
    togglePaused,
    holdBriefly,
    seekTo,
  };
}
