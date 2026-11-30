import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildTranscriptWindow,
  mergeRecognitionChunks,
  RECOGNITION_WINDOW_WORDS,
  inferRecognitionLang,
  messageForSpeechError,
  shouldRestartAfterSpeechError,
  SPEECH_DENIED_MESSAGE,
  SPEECH_NO_MIC_MESSAGE,
} from './speech-follow';

test('restarts recognition after transient errors and stops on permission or abort', () => {
  assert.equal(shouldRestartAfterSpeechError('no-speech'), true);
  assert.equal(shouldRestartAfterSpeechError('network'), true);
  assert.equal(shouldRestartAfterSpeechError('aborted'), false);
  assert.equal(shouldRestartAfterSpeechError('not-allowed'), false);
  assert.equal(shouldRestartAfterSpeechError('service-not-allowed'), false);
  assert.equal(shouldRestartAfterSpeechError('audio-capture'), false);
  assert.equal(shouldRestartAfterSpeechError('language-not-supported'), false);
});

test('permission and missing microphone have distinct Spanish messages', () => {
  assert.match(messageForSpeechError('not-allowed'), /micrófono/);
  assert.equal(messageForSpeechError('not-allowed'), SPEECH_DENIED_MESSAGE);
  assert.equal(messageForSpeechError('audio-capture'), SPEECH_NO_MIC_MESSAGE);
  assert.match(messageForSpeechError('service-not-allowed'), /HTTPS/);
});

test('recognition language defaults to es-AR and can come from the song', () => {
  assert.equal(inferRecognitionLang({}), 'es-AR');
  assert.equal(inferRecognitionLang({ lyrics: 'luna llena' }), 'es-AR');
  assert.equal(inferRecognitionLang({ language: 'es' }), 'es-AR');
  assert.equal(inferRecognitionLang({ language: 'es-MX' }), 'es-MX');
  assert.equal(inferRecognitionLang({ language: 'en' }), 'en-US');
  assert.equal(inferRecognitionLang({ language: 'pt-BR' }), 'pt-BR');
  assert.equal(inferRecognitionLang({ language: 'klingon' }), 'es-AR');

  const spanish = 'Caminando por la vereda bajo la luna que ilumina la ciudad';
  assert.equal(inferRecognitionLang({ lyrics: spanish }), 'es-AR');

  const english = 'Purple haze all in my brain Lately things just dont seem the same Excuse me while I kiss the sky';
  assert.equal(inferRecognitionLang({ lyrics: english }), 'en-US');
  assert.equal(inferRecognitionLang({ language: 'es', lyrics: english }), 'es-AR');
});

test('dedupes Chrome interim rewrites and repeated finals', () => {
  // Cada resultado extiende al anterior (Android/Chrome marca todo como final).
  assert.deepEqual(
    mergeRecognitionChunks(['hola', 'hola mundo', 'hola mundo como estas']),
    ['hola', 'mundo', 'como', 'estas'],
  );
  // Final repetido + interino que lo reescribe con una palabra corregida.
  assert.equal(
    buildTranscriptWindow(['y volar volar volar', 'y volar volar volar', 'y volar volar volar sin mirar atras']),
    'y volar volar volar sin mirar atras',
  );
  assert.equal(buildTranscriptWindow(['caminando por la bereda', 'caminando por la vereda bajo']), 'caminando por la vereda bajo');
});

test('keeps distinct consecutive phrases and trims overlapping heads', () => {
  assert.equal(buildTranscriptWindow(['y volar', 'y canta el viento']), 'y volar y canta el viento');
  assert.equal(buildTranscriptWindow(['el tiempo pasa lento', 'pasa lento las horas no se van']), 'el tiempo pasa lento las horas no se van');
  // Una frase repetida en la cola no se duplica.
  assert.equal(buildTranscriptWindow(['el tiempo pasa lento', 'pasa lento']), 'el tiempo pasa lento');
});

test('sliding window keeps only the last N words and handles empties', () => {
  const long = Array.from({ length: 40 }, (_, i) => `palabra${i}`).join(' ');
  const out = buildTranscriptWindow([long]).split(' ');
  assert.equal(out.length, RECOGNITION_WINDOW_WORDS);
  assert.equal(out[out.length - 1], 'palabra39');
  assert.equal(buildTranscriptWindow([]), '');
  assert.equal(buildTranscriptWindow(['', '  ']), '');
  assert.equal(buildTranscriptWindow(['uno dos tres cuatro'], 2), 'tres cuatro');
});

test('short English and Spanish lyrics choose a useful recognition language', () => {
  assert.equal(inferRecognitionLang({ lyrics: 'I will never leave' }), 'en-US');
  assert.equal(inferRecognitionLang({ lyrics: 'Yo quiero cantar' }), 'es-AR');
});
