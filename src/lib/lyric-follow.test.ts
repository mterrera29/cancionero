import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_MIN_CONFIDENCE,
  alignLyrics,
  followTranscript,
  isIgnorableLyricLine,
  normalizeForMatch,
  lostStage,
  phoneticFold,
  updateMisses,
} from './lyric-follow';

const SONG = [
  'Caminando por la vereda',
  'bajo la luna llena',
  '',
  'Y volar, volar, volar',
  'sin mirar atrás',
  '',
  'El tiempo pasa lento',
  'las horas no se van',
  '',
  '[Coro]',
  'Am        G',
  'Y volar, volar, volar',
  'sin mirar atrás',
  '',
  'Instrumental',
  'Eb|----------------|',
];

test('normalizeForMatch strips accents, case, and punctuation', () => {
  assert.equal(normalizeForMatch('¿Dónde está el corazón que amé?'), 'donde esta el corazon que ame');
  assert.equal(normalizeForMatch("  Goin'   HOME!! "), 'goin home');
});

test('matches a line ignoring accents, case, and punctuation', () => {
  const result = alignLyrics({
    transcript: 'donde esta el corazon que ame',
    lines: ['¿Dónde está el corazón que amé?'],
    currentIndex: null,
  });
  assert.equal(result.lineIndex, 0);
  assert.equal(result.moved, true);
  assert.ok(result.confidence >= DEFAULT_MIN_CONFIDENCE);
});

test('tolerates small recognition errors', () => {
  const result = alignLyrics({
    transcript: 'caminado por la bereda',
    lines: ['Caminando por la vereda'],
    currentIndex: null,
  });
  assert.equal(result.lineIndex, 0);
  assert.equal(result.moved, true);
});

test('ignores chord-only, tab, and instrumental lines', () => {
  const lines = [
    '[Intro]',
    'Am  G  E  Am',
    'F#m  C/G',
    'N.C.',
    'Eb|----------------|',
    'Instrumental',
    '(Solo)',
    "Hey Joe, where you goin' with that gun in your hand?",
  ];
  for (const line of lines.slice(0, 7)) {
    assert.equal(isIgnorableLyricLine(line), true, line);
  }
  assert.equal(isIgnorableLyricLine('Am I happy or in misery?'), false);
  assert.equal(isIgnorableLyricLine('Y volar, volar, volar'), false);

  const result = alignLyrics({
    transcript: 'hey joe where you goin with that gun in your hand',
    lines,
    currentIndex: null,
  });
  assert.equal(result.lineIndex, 7);
});

test('repeated chorus prefers the copy near the current position', () => {
  const first = alignLyrics({
    transcript: 'y volar volar volar',
    lines: SONG,
    currentIndex: null,
  });
  assert.equal(first.lineIndex, 3);

  const second = alignLyrics({
    transcript: 'y volar volar volar',
    lines: SONG,
    currentIndex: 7,
  });
  assert.equal(second.lineIndex, 11);
  assert.equal(second.moved, true);

  const stayOnSecond = alignLyrics({
    transcript: 'y volar volar volar',
    lines: SONG,
    currentIndex: 11,
  });
  assert.equal(stayOnSecond.lineIndex, 11);
  assert.equal(stayOnSecond.moved, false);
});

test('staged recovery permits backward and far-forward jumps after misses', () => {
  // This changed intentionally: large jumps require staged recovery.
  const back = alignLyrics({
    transcript: 'caminando por la vereda',
    lines: SONG,
    currentIndex: 11,
  });
  assert.equal(back.lineIndex, 11);
  assert.equal(back.moved, false);

  const recoveredBack = alignLyrics({
    transcript: 'caminando por la vereda',
    lines: SONG,
    currentIndex: 11,
    misses: 6,
  });
  assert.equal(recoveredBack.lineIndex, 0);
  assert.equal(recoveredBack.moved, true);
  assert.ok(recoveredBack.confidence >= 0.84);

  const filler = Array.from({ length: 18 }, (_, index) => `palabras unicas ${index} alfa bravo`);
  const longSong = ['Caminando por la vereda', ...filler, 'El cóndor pasa sobre el valle'];
  const forward = alignLyrics({
    transcript: 'el condor pasa sobre el valle',
    lines: longSong,
    currentIndex: 0,
  });
  assert.equal(forward.lineIndex, 0);
  assert.equal(forward.moved, false);

  // Faster recovery policy: one miss plus a clear, informative, high-confidence match recovers a far jump.
  const recoveredForward = alignLyrics({
    transcript: 'el condor pasa sobre el valle',
    lines: longSong,
    currentIndex: 0,
    misses: 1,
  });
  assert.equal(recoveredForward.lineIndex, 1 + filler.length);
  assert.equal(recoveredForward.moved, true);

  const fullyRecoveredForward = alignLyrics({
    transcript: 'el condor pasa sobre el valle',
    lines: longSong,
    currentIndex: 0,
    misses: 6,
  });
  assert.equal(fullyRecoveredForward.lineIndex, 1 + filler.length);
  assert.equal(fullyRecoveredForward.moved, true);
});

test('low confidence does not move', () => {
  const vague = alignLyrics({
    transcript: 'eh um la',
    lines: SONG,
    currentIndex: 7,
  });
  assert.equal(vague.moved, false);
  assert.equal(vague.lineIndex, 7);
  assert.ok(vague.confidence < DEFAULT_MIN_CONFIDENCE);

  const weakOverlap = alignLyrics({
    transcript: 'la la la',
    lines: SONG,
    currentIndex: 11,
  });
  assert.equal(weakOverlap.moved, false);
  assert.equal(weakOverlap.lineIndex, 11);
});

test('unrelated noise does not move the position', () => {
  const noise = alignLyrics({
    transcript: 'microondas partido zapato bicicleta',
    lines: SONG,
    currentIndex: 1,
  });
  assert.equal(noise.moved, false);
  assert.equal(noise.lineIndex, 1);
  assert.ok(noise.confidence < DEFAULT_MIN_CONFIDENCE);

  const anchored = alignLyrics({
    transcript: 'caminando por la vereda bajo la luna llena microondas partido zapato',
    lines: SONG,
    currentIndex: 1,
  });
  assert.equal(anchored.lineIndex, 1);
  assert.equal(anchored.moved, false);
});

test('simulated transcript stream follows a song through a repeated chorus', () => {
  const phrases = [
    'caminando por la vereda',
    'bajo la luna llena',
    'y volar volar volar',
    'sin mirar atras',
    'el tiempo pasa lento',
    'las horas no se van',
    'y volar volar volar',
    'sin mirar atras',
  ];
  const expected = [0, 1, 3, 4, 6, 7, 11, 12];
  let accumulated = '';
  const snapshots = phrases.map((phrase) => {
    accumulated = `${accumulated} ${phrase}`.trim();
    return accumulated;
  });

  const results = followTranscript(snapshots, SONG);
  assert.deepEqual(results.map((result) => result.lineIndex), expected);
  assert.ok(results.every((result, index) => index === 0 || result.lineIndex !== 3 || expected[index] === 3));

  // After a recognizer restart the buffer only has the new phrase, not the whole song.
  const restarted = followTranscript(
    ['el tiempo pasa lento', 'el tiempo pasa lento las horas no se van', 'y volar volar volar'],
    SONG,
  );
  assert.deepEqual(restarted.map((result) => result.lineIndex), [6, 7, 11]);
});

const stagedSong = [
  'Brilla la tarde sobre el mar', 'Cruzo despacio la ciudad', 'Guardo tu voz dentro de mí',
  'Y canta el viento por acá', 'Vuelven las luces a bailar', 'Y canta el viento por acá',
  'Duermen las calles junto al río', 'Sigo buscando claridad', 'Y canta el viento por acá',
  'Nada consigue detenerme', 'Muy lejos nace otra canción', 'Regresa el día una vez más',
];
const alignStaged = (transcript: string, currentIndex: number, misses = 0) =>
  alignLyrics({ transcript, lines: stagedSong, currentIndex, misses });

test('prefers the next line', () => {
  assert.equal(alignStaged('y canta el viento por aca', 2).lineIndex, 3);
});

test('can skip a line within the initial forward window', () => {
  assert.equal(alignStaged('nada consigue detenerme', 1).lineIndex, 1);
  assert.equal(alignStaged('nada consigue detenerme', 1, 3).lineIndex, 9);
});

test('hysteresis stays on the current line when it remains a confident match', () => {
  const stay = alignStaged('cruzo despacio la ciudad', 1);
  assert.equal(stay.lineIndex, 1);
  assert.equal(stay.moved, false);
});

test('repeated chorus selects the nearest forward copy', () => {
  assert.equal(alignStaged('y canta el viento por aca', 2).lineIndex, 3);
  assert.equal(alignStaged('y canta el viento por aca', 7).lineIndex, 8);
});

test('noise does not move and reports a lost match', () => {
  const noise = alignStaged('microondas bicicleta', 2);
  assert.equal(noise.moved, false);
  assert.equal(noise.heard, true);
  assert.equal(noise.lost, true);
});

test('lost stages widen the search and allow recovery', () => {
  assert.equal(alignStaged('nada consigue detenerme', 1).lineIndex, 1);
  assert.equal(alignStaged('nada consigue detenerme', 1, 3).lineIndex, 9);
  assert.equal(alignStaged('brilla la tarde sobre el mar', 9).lineIndex, 9);
  assert.equal(alignStaged('brilla la tarde sobre el mar', 9, 6).lineIndex, 0);
  assert.equal(lostStage(0), 0);
  assert.equal(lostStage(3), 1);
  assert.equal(lostStage(6), 2);
});

test('manual re-sync anchors the next phrase at the clicked line', () => {
  assert.equal(alignStaged('duermen las calles junto al rio', 6).lineIndex, 6);
  assert.equal(alignStaged('y canta el viento por aca', 6).lineIndex, 8);
});



test('phoneticFold unifies b/v, s/z/c, ll/y, silent h and keeps ch', () => {
  assert.equal(phoneticFold('vaca'), phoneticFold('baka'));
  assert.equal(phoneticFold('cielo'), phoneticFold('sielo'));
  assert.equal(phoneticFold('corazon'), phoneticFold('korason'));
  assert.equal(phoneticFold('calle'), phoneticFold('caye'));
  assert.equal(phoneticFold('hoy'), 'oy');
  assert.notEqual(phoneticFold('chico'), phoneticFold('sico'));
  assert.equal(phoneticFold('h'), 'h');
});

const NOISY = [
  'Hoy vuelvo a mi casa vieja',
  'con la luna sobre el hombro',
  'cada calle me recuerda',
  'el cielo de aquella infancia',
  '',
  '[Coro]',
  'Cantaré hasta que amanezca',
  'bajo el cielo de mi pueblo',
  'Cantaré hasta que amanezca',
  'bajo el cielo de mi pueblo',
  '',
  'La zorra cruza el camino',
  'llevando su sombra al río',
];

test('misheard Spanish (v/b, s/z/c, ll/y, dropped h, no accents) still aligns', () => {
  // "hoy buelbo a mi kasa bieja con la luna sobre el ombro"
  const r = alignLyrics({
    transcript: 'oy buelvo a mi casa bieja con la luna sobre el ombro',
    lines: NOISY,
    currentIndex: null,
  });
  assert.equal(r.lineIndex, 1);
  const calle = alignLyrics({
    transcript: 'cada caye me recuerda el sielo de aquella infancia',
    lines: NOISY,
    currentIndex: 1,
  });
  assert.equal(calle.lineIndex, 3);
  const zorra = alignLyrics({
    transcript: 'la sorra crusa el camino yevando su sombra',
    lines: NOISY,
    currentIndex: 9,
  });
  assert.equal(zorra.lineIndex, 12);
});

test('partial phrases advance token by token through the line, then the next line', () => {
  const snapshots = [
    'hoy vuelvo a mi casa',
    'hoy vuelvo a mi casa vieja con la',
    'hoy vuelvo a mi casa vieja con la luna sobre el',
    'hoy vuelvo a mi casa vieja con la luna sobre el hombro cada calle',
  ];
  const r = followTranscript(snapshots, NOISY);
  assert.deepEqual(r.map((x) => x.lineIndex), [0, 1, 1, 2]);
});

test('empty, single-word and stop-word-only windows never move', () => {
  for (const transcript of ['', 'sol', 'el la de que', 'y el de la que en', 'eh um']) {
    const r = alignLyrics({ transcript, lines: NOISY, currentIndex: 3, misses: 6 });
    assert.equal(r.moved, false, transcript);
    assert.equal(r.lineIndex, 3, transcript);
  }
});

test('repeated chorus: stays on the later copy once past the first', () => {
  // Estribillo en 6-9 (cada copia en 2 líneas). Ya estamos en la segunda copia (línea 8).
  const r = alignLyrics({ transcript: 'cantare hasta que amanezca', lines: NOISY, currentIndex: 8 });
  assert.equal(r.lineIndex, 8);
  assert.equal(r.moved, false);
  const next = alignLyrics({
    transcript: 'cantare hasta que amanezca bajo el cielo de mi pueblo',
    lines: NOISY,
    currentIndex: 8,
  });
  assert.equal(next.lineIndex, 9);
  // Desde el verso, la primera copia por delante gana a la segunda.
  const first = alignLyrics({ transcript: 'cantare hasta que amanezca', lines: NOISY, currentIndex: 3 });
  assert.equal(first.lineIndex, 6);
});

test('skipped verse: a clear jump ahead is held back once, then recovered', () => {
  const filler = Array.from({ length: 30 }, (_, i) => `relleno distinto numero ${i} sobre ${i + 100}`);
  const lines = ['Hoy vuelvo a mi casa vieja', ...filler, 'Navegando el rio sin timon ni luz'];
  const transcript = 'navegando el rio sin timon ni luz';
  const first = alignLyrics({ transcript, lines, currentIndex: 0 });
  assert.equal(first.moved, false);
  assert.equal(first.lost, true);
  const second = alignLyrics({ transcript, lines, currentIndex: 0, misses: updateMisses(0, first) });
  assert.equal(second.lineIndex, 31);
  assert.equal(second.moved, true);
  // Con poco más que ruido no se salta ni perdido del todo.
  const noise = alignLyrics({ transcript: 'microondas bicicleta la la', lines, currentIndex: 0, misses: 9 });
  assert.equal(noise.moved, false);
});

test('recognizer restart mid-song keeps the position (does not go back to verse 1)', () => {
  const r = alignLyrics({ transcript: 'cantare hasta que amanezca', lines: NOISY, currentIndex: 8, misses: 0 });
  assert.equal(r.lineIndex, 8);
  // Buffer vacío tras el reinicio: ni se mueve ni cuenta como miss.
  const empty = alignLyrics({ transcript: '', lines: NOISY, currentIndex: 8 });
  assert.equal(empty.lineIndex, 8);
  assert.equal(updateMisses(2, empty), 2);
  // Frase corta nueva del verso siguiente: continúa desde la línea actual.
  const cont = alignLyrics({ transcript: 'la zorra cruza el camino', lines: NOISY, currentIndex: 9 });
  assert.equal(cont.lineIndex, 11);
});

test('time prior nudges to the next line when the transcript is ambiguous, not on noise', () => {
  const dup = ['Hoy canto otra vez', 'Hoy canto otra vez', 'Y sigo caminando solo'];
  const transcript = 'hoy canto otra vez';
  const quick = alignLyrics({ transcript, lines: dup, currentIndex: 0, elapsedMsSinceConfirm: 500 });
  assert.equal(quick.lineIndex, 0);
  const noElapsed = alignLyrics({ transcript, lines: dup, currentIndex: 0 });
  assert.equal(noElapsed.lineIndex, 0);
  const slow = alignLyrics({ transcript, lines: dup, currentIndex: 0, elapsedMsSinceConfirm: 9000 });
  assert.equal(slow.lineIndex, 1);
  assert.equal(slow.moved, true);
  const noise = alignLyrics({
    transcript: 'microondas bicicleta zapato',
    lines: dup,
    currentIndex: 0,
    elapsedMsSinceConfirm: 30000,
  });
  assert.equal(noise.moved, false);
  assert.equal(noise.lineIndex, 0);
});

test('followTranscript walks Chrome-like growing snapshots with a restart in the middle', () => {
  const r = followTranscript(
    [
      'hoy vuelvo a mi casa vieja',
      'hoy vuelvo a mi casa vieja con la luna sobre el hombro',
      'cada calle me recuerda',
      'el cielo de aquella infancia',
      'cantare hasta que amanezca',
      'bajo el cielo de mi pueblo',
    ],
    NOISY,
    { snapshotIntervalMs: 2000 },
  );
  assert.deepEqual(r.map((x) => x.lineIndex), [0, 1, 2, 3, 6, 7]);
});

test('updateMisses resets on confirmation, counts losses, ignores silence', () => {
  assert.equal(updateMisses(3, { lineIndex: 1, confidence: 1, moved: true, heard: true, lost: false }), 0);
  assert.equal(updateMisses(3, { lineIndex: 1, confidence: 0, moved: false, heard: true, lost: true }), 4);
  assert.equal(updateMisses(3, { lineIndex: 1, confidence: 0, moved: false }), 3);
});

test('English singing matches expanded contractions without applying Spanish phonetics', () => {
  const lines = ["I'm gonna find my way", "You don't have to stay"];
  const first = alignLyrics({ lines, language: 'en-US', sequential: true, currentIndex: null, transcript: 'i am going to find my way' });
  assert.equal(first.lineIndex, 0);
  assert.equal(alignLyrics({ lines, language: 'en-US', sequential: true, currentIndex: 0, transcript: 'you do not have to stay' }).lineIndex, 1);
});

test('sequential singing crosses sections but never skips into a later chorus after noise', () => {
  const lines = ['Sube la marea', '[Verse]', 'Vuelvo pa cantar', 'Cae la noche', 'Sube la marea'];
  const step = (currentIndex: number, transcript: string) =>
    alignLyrics({ lines, language: 'es-AR', sequential: true, currentIndex, transcript, misses: 20 });
  assert.equal(step(0, 'cae la noche').lineIndex, 0);
  assert.equal(step(0, 'vuelvo para cantar').lineIndex, 2);
  assert.equal(step(2, 'sube la marea').lineIndex, 2);
  assert.equal(step(3, 'sube la marea').lineIndex, 4);
});

test('a distinct one-word sung line can advance an anchored performance', () => {
  assert.equal(alignLyrics({ sequential: true, transcript: 'Remember', language: 'en-US',
    lines: ['Call me by my name', 'Remember', 'Stay with me'], currentIndex: 0 }).lineIndex, 1);
});

test('sequential follow recovers a missed line and resumes normal tracking', () => {
  const lines = ['Brillan faroles sobre el puerto', 'Giran barcos entre las olas', '[Coro]', 'Am  G',
    'Tiembla despacio la madera', 'Vuelven viajeros del invierno'];
  const positions = followTranscript([lines[0], 'ruido desconocido', 'voces lejanas',
    'algo confuso tiembla despacio la madera', lines[5]], lines, { sequential: true, snapshotIntervalMs: 1000 });
  assert.deepEqual(positions.map(result => result.lineIndex), [0, 0, 0, 4, 5]);
});

test('sequential recovery needs repeated misses and distinctive local evidence', () => {
  const lines = ['Brillan faroles sobre el puerto', 'Giran barcos entre las olas',
    'Tiembla despacio la madera', 'Vuelven viajeros del invierno', 'Cantan sirenas sobre rocas'];
  const track = (transcript: string, misses: number, song = lines) =>
    alignLyrics({ lines: song, currentIndex: 0, transcript, sequential: true, misses }).lineIndex;
  assert.equal(track(lines[2], 1), 0);
  assert.equal(track('tiembla despacio', 4), 0);
  assert.equal(track('oh oh oh', 4), 0);
  assert.equal(track(lines[4], 4), 0);
  assert.equal(track(lines[2], 4, [...lines, 'Otra vez tiembla despacio la madera']), 0);
});
