'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Image from 'next/image';
import { ArrowLeft, Music, Edit3, Trash2, List, Columns } from 'lucide-react';
import SongContentView from '@/components/SongContentView';
import SongPlayerBar from '@/components/SongPlayerBar';
import LyricFollowControls, { LyricFollowNotice } from '@/components/LyricFollowControls';
import { useLyricAudioFollow } from '@/hooks/useLyricAudioFollow';
import { inferRecognitionLang } from '@/lib/speech-follow';
import Modal from '@/components/Modal';
import NewSongForm from '@/components/NewSongForm';
import { SongDetailSkeleton } from '@/components/Skeleton';
import { getCachedCover, setCachedCover } from '@/lib/cover-cache';
import { useWakeLock } from '@/hooks/useWakeLock';
import { useAuth } from '@/hooks/useAuth';
import CozyCover from '@/components/CozyCover';
import { Candle } from '@/components/IconsCozy';

export default function SongDetailsPage() {
  const params = useParams();
  const router = useRouter();
  const { userId, getToken } = useAuth();
  useWakeLock();

  const [song, setSong] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [isOwner, setIsOwner] = useState(false);
  const [activeTab, setActiveTab] = useState('lyrics');
  const [fontSizeLyrics, setFontSizeLyrics] = useState(14);
  const [fontSizeChords, setFontSizeChords] = useState(14);
  const [lineHeight, setLineHeight] = useState(1);
  const [displayMode, setDisplayMode] = useState<'vertical' | 'horizontal'>('vertical');
  const [scrollSpeed, setScrollSpeed] = useState(0.3);
  const [delayTime, setDelayTime] = useState(0);
  const [showEdit, setShowEdit] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const horizontalScrollRef = useRef<HTMLDivElement | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isInitialLoad = useRef(true);

  const activeLyricText = song
    ? (activeTab === 'chords' ? (song.chords ?? '') : (song.lyrics ?? ''))
    : '';
  const recognitionLang = inferRecognitionLang({
    language: typeof song?.language === 'string' ? song.language : null,
    lyrics: String(song?.lyrics || song?.chords || ''),
  });
  const audioFollow = useLyricAudioFollow(activeLyricText, recognitionLang);

  // Cargar/recargar canción
  const loadSong = useCallback(async () => {
    setLoading(true);
    try {
      // First try: load as owner via userId route
      if (userId) {
        const token = await getToken();
        const r = await fetch(`/api/songs/${userId}/${params.id}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (r.ok) {
          const data = await r.json();
          setSong(data);
          setIsOwner(true);
          applySettings(data);
          return;
        }
      }

      // Second try: load as public song
      const r = await fetch(`/api/songs/public/${params.id}`);
      if (r.ok) {
        const data = await r.json();
        setSong(data);
        setIsOwner(false);
        applySettings(data);
        return;
      }

      // Not found
      setSong(null);
    } catch {
      setSong(null);
    } finally {
      setLoading(false);
      isInitialLoad.current = false;
    }
  }, [userId, params.id]);

  function applySettings(data: any) {
    setFontSizeLyrics(data.fontSizeLyrics ?? 14);
    setFontSizeChords(data.fontSizeChords ?? 14);
    setLineHeight(data.lineHeight ?? 1);
    setDisplayMode(data.displayMode ?? 'vertical');
    setScrollSpeed(data.scrollSpeed ?? 0.3);
    setDelayTime(data.delayTime ?? 0);
    if (!data.cover && data.title && userId) {
      const query = data.title + ' ' + (data.artist || '');
      const cached = getCachedCover(query);
      if (cached !== undefined) {
        if (cached) setSong((prev: any) => prev ? { ...prev, cover: cached } : prev);
      } else {
        fetch(`/api/spotify/search?q=${encodeURIComponent(query)}&type=track`)
          .then(r => r.json())
          .then(sp => {
            const cover = sp.tracks?.[0]?.cover;
            setCachedCover(query, cover || null);
            if (cover) {
              getToken().then(token => {
                fetch(`/api/songs/${userId}/${params.id}`, {
                  method: 'PUT',
                  headers: {
                    'Content-Type': 'application/json',
                    ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
                  },
                  body: JSON.stringify({ cover }),
                });
              });
              setSong((prev: any) => prev ? { ...prev, cover } : prev);
            }
          })
          .catch(() => { setCachedCover(query, null); });
      }
    }
  }

  useEffect(() => { loadSong(); }, [loadSong]);

  async function deleteSong() {
    if (!userId) return;
    const token = await getToken();
    await fetch(`/api/songs/${userId}/${params.id}`, {
      method: 'DELETE',
      headers: { ...(token ? { 'Authorization': `Bearer ${token}` } : {}) },
    });
    router.push('/');
  }

  async function saveSettings() {
    if (!userId) return;
    const token = await getToken();
    await fetch(`/api/songs/${userId}/${params.id}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        fontSizeLyrics,
        fontSizeChords,
        lineHeight,
        displayMode,
        scrollSpeed,
        delayTime,
      }),
    });
  }

  useEffect(() => {
    if (isInitialLoad.current) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(saveSettings, 500);
    return () => { if (saveTimerRef.current) clearTimeout(saveTimerRef.current); };
  }, [fontSizeLyrics, fontSizeChords, lineHeight, displayMode]);

  if (loading) return <SongDetailSkeleton />;

  if (!song) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6" style={{ background: 'var(--bg-primary)' }}>
        <div className="text-center">
          <Music className="w-14 h-14 mx-auto mb-4" style={{ color: 'var(--text-muted)' }} />
          <p className="text-lg mb-4" style={{ color: 'var(--text-secondary)' }}>Canción no encontrada</p>
          <button onClick={() => router.push('/')} className="btn-cozy bg-warm-tan hover:bg-dusty-rose text-charcoal px-6 py-2.5 transition-all">Volver</button>
        </div>
      </div>
    );
  }

  return (
    <main className="min-h-screen" style={{ background: 'var(--bg-primary)' }}>
      {displayMode === 'horizontal' ? (
        /* ── Modo horizontal: header mínimo + columnas full ── */
        <>
          <div
            className="flex items-center gap-2 px-4"
            style={{ height: '44px', background: 'var(--header-bg)', borderBottom: '1px solid var(--border-color)' }}
          >
            <div className="flex items-center gap-2 min-w-0 shrink-0">
              <button onClick={() => router.back()} className="shrink-0 p-1.5 rounded-lg hover:bg-terracotta/20 transition-colors">
                <ArrowLeft className="w-4 h-4" style={{ color: 'var(--text-secondary)' }} />
              </button>
              <span className="text-sm font-medium truncate max-w-[120px] sm:max-w-none" style={{ color: 'var(--text-primary)' }}>{song.title}</span>
              <span className="text-sm hidden sm:inline" style={{ color: 'var(--text-muted)' }}>— {song.artist}</span>
            </div>

            {/* Tabs lyrics/chords */}
            <div className="flex items-center gap-1 mx-auto">
              {['lyrics', 'chords'].map(tab => (
                <button
                  key={tab}
                  onClick={() => setActiveTab(tab)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all ${
                    activeTab === tab ? 'btn-cozy bg-terracotta text-white' : 'hover:bg-terracotta/10'
                  }`}
                  style={{ color: activeTab === tab ? '#fff' : 'var(--text-secondary)' }}
                >
                  {{ lyrics: 'Letra', chords: 'Acordes' }[tab]}
                </button>
              ))}
              <span className="w-px h-5 mx-1" style={{ background: 'var(--border-color)' }} />
              <button
                onClick={() => setDisplayMode('vertical')}
                className="p-1.5 rounded-lg transition-all hover:bg-terracotta/15"
                title="Vertical"
              >
                <List className="w-4 h-4" style={{ color: 'var(--text-secondary)' }} />
              </button>
              <button
                onClick={() => setDisplayMode('horizontal')}
                className="p-1.5 rounded-lg transition-all bg-terracotta/25"
                title="Horizontal"
              >
                <Columns className="w-4 h-4" style={{ color: 'var(--color-warm-tan)' }} />
              </button>
              <span className="w-px h-5 mx-1" style={{ background: 'var(--border-color)' }} />
              <LyricFollowControls
                listening={audioFollow.listening}
                paused={audioFollow.paused}
                onToggleListen={audioFollow.toggleListening}
                onTogglePause={audioFollow.togglePaused}
              />
            </div>

            {isOwner ? (
              <div className="flex gap-0.5 shrink-0">
                <button onClick={() => setShowEdit(true)} className="p-1.5 rounded-lg hover:bg-terracotta/20 transition-colors" title="Editar">
                  <Edit3 className="w-4 h-4 text-warm-tan" />
                </button>
                <button onClick={() => setShowDelete(true)} className="p-1.5 rounded-lg hover:bg-red-500/10 transition-colors" title="Eliminar">
                  <Trash2 className="w-4 h-4 text-red-400" />
                </button>
              </div>
            ) : song.displayName ? (
              <span className="text-xs shrink-0" style={{ color: 'var(--text-muted)' }}>
                por {song.displayName}
              </span>
            ) : null}
          </div>
          <div className="w-full flex flex-col" style={{ height: 'calc(100vh - 44px - 72px)' }}>
            <LyricFollowNotice message={audioFollow.error ?? (audioFollow.listening && !audioFollow.paused && !audioFollow.held && audioFollow.searching ? 'Buscando tu línea…' : null)} compact />
            <div className="flex-1 min-h-0">
              <SongContentView
                lyrics={song.lyrics}
                chords={song.chords}
                activeTab={activeTab}
                fontSize={activeTab === 'lyrics' ? fontSizeLyrics : fontSizeChords}
                lineHeight={lineHeight}
                displayMode={displayMode}
                horizontalScrollRef={horizontalScrollRef}
                activeLineIndex={audioFollow.lineIndex}
                followScroll={audioFollow.following}
                onUserScroll={audioFollow.holdBriefly}
              />
            </div>
          </div>
        </>
      ) : (
        /* ── Modo vertical: layout con header y tabs ── */
        <div className="max-w-3xl mx-auto px-6 pb-24 pt-20 animate-fade-in">
          <div className="flex items-start gap-5 mb-8">
            <button onClick={() => router.back()} className="shrink-0 mt-1 p-1.5 rounded-lg hover:bg-terracotta/20 transition-colors">
              <ArrowLeft className="w-5 h-5" style={{ color: 'var(--text-secondary)' }} />
            </button>
            {song.cover ? (
              <Image src={song.cover} alt="" width={80} height={80} className="w-20 h-20 rounded-2xl object-cover shrink-0 shadow-lg animate-float" />
            ) : (
              <CozyCover seed={`${song.title}-${song.artist}`} genre={song.genre} size={80} className="rounded-2xl shadow-lg animate-float" />
            )}
            <div className="flex-1 min-w-0">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h1 className="text-3xl font-heading mb-1 truncate" style={{ color: 'var(--text-primary)' }}>{song.title}</h1>
                  <p className="text-sm truncate" style={{ color: 'var(--text-secondary)' }}>{song.artist}</p>
                  {!isOwner && song.displayName && (
                    <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
                      por {song.displayName}
                    </p>
                  )}
                </div>
                {isOwner && (
                  <div className="flex gap-1 shrink-0">
                    <button onClick={() => setShowEdit(true)} className="p-2 rounded-xl hover:bg-terracotta/20 transition-colors" title="Editar">
                      <Edit3 className="w-4 h-4 text-warm-tan" />
                    </button>
                    <button onClick={() => setShowDelete(true)} className="p-2 rounded-xl hover:bg-red-500/10 transition-colors" title="Eliminar">
                      <Trash2 className="w-4 h-4 text-red-400" />
                    </button>
                  </div>
                )}
              </div>
              <span className="inline-flex items-center gap-1.5 mt-2 text-[11px] px-2.5 py-1 rounded-full" style={{ background: 'var(--bg-card)', color: 'var(--text-secondary)' }}>
                <Candle className="w-3.5 h-3.5" />{song.genre}</span>
            </div>
          </div>

          <div
            className="sticky top-0 z-30 -mx-6 px-6 pt-1 mb-6"
            style={{ borderBottom: '1px solid var(--border-color)', background: 'var(--bg-primary)' }}
          >
            <div className="flex items-center">
              {['lyrics', 'chords'].map(tab => (
                <button
                  key={tab}
                  onClick={() => setActiveTab(tab)}
                  className={`px-5 py-3 text-sm font-medium transition-all border-b-2 -mb-[1px] ${
                    activeTab === tab
                      ? 'text-warm-tan border-warm-tan'
                      : 'border-transparent'
                  }`}
                  style={{ color: activeTab === tab ? undefined : 'var(--text-secondary)' }}
                >
                  {{ lyrics: 'Letra', chords: 'Acordes' }[tab]}
                </button>
              ))}
              <div className="flex items-center gap-1 ml-auto">
                <LyricFollowControls
                  listening={audioFollow.listening}
                  paused={audioFollow.paused}
                  onToggleListen={audioFollow.toggleListening}
                  onTogglePause={audioFollow.togglePaused}
                />
                <span className="w-px h-5 mx-1" style={{ background: 'var(--border-color)' }} />
                <button
                  onClick={() => setDisplayMode('vertical')}
                  className="p-1.5 rounded-lg transition-all bg-terracotta/25"
                  title="Vertical"
                >
                  <List className="w-4 h-4" style={{ color: 'var(--color-warm-tan)' }} />
                </button>
                <button
                  onClick={() => setDisplayMode('horizontal')}
                  className="p-1.5 rounded-lg transition-all hover:bg-terracotta/15"
                  title="Horizontal"
                >
                  <Columns className="w-4 h-4" style={{ color: 'var(--text-secondary)' }} />
                </button>
              </div>
            </div>
            <LyricFollowNotice message={audioFollow.error ?? (audioFollow.listening && !audioFollow.paused && !audioFollow.held && audioFollow.searching ? 'Buscando tu línea…' : null)} />
          </div>

          <SongContentView
            lyrics={song.lyrics}
            chords={song.chords}
            activeTab={activeTab}
            fontSize={activeTab === 'lyrics' ? fontSizeLyrics : fontSizeChords}
            lineHeight={lineHeight}
            displayMode={displayMode}
            activeLineIndex={audioFollow.lineIndex}
            followScroll={audioFollow.following}
            onUserScroll={audioFollow.holdBriefly}
          />
        </div>
      )}

      <SongPlayerBar
        fontSizeLyrics={fontSizeLyrics}
        fontSizeChords={fontSizeChords}
        setFontSizeLyrics={setFontSizeLyrics}
        setFontSizeChords={setFontSizeChords}
        lineHeight={lineHeight}
        setLineHeight={setLineHeight}
        displayMode={displayMode}
        scrollSpeed={scrollSpeed}
        setScrollSpeed={setScrollSpeed}
        delayTime={delayTime}
        setDelayTime={setDelayTime}
        activeTab={activeTab}
        horizontalScrollRef={horizontalScrollRef}
      />

      {userId && (
        <Modal isOpen={showEdit} onClose={() => setShowEdit(false)}>
          <div className="p-6">
            <h2 className="text-lg font-bold text-warm-tan mb-6">Editar Canción</h2>
            <NewSongForm
              userId={userId}
              onClose={() => setShowEdit(false)}
              onSuccess={() => { loadSong(); setShowEdit(false); }}
              editSong={song}
            />
          </div>
        </Modal>
      )}

      {isOwner && (
        <Modal isOpen={showDelete} onClose={() => setShowDelete(false)}>
          <div className="p-6">
            <h2 className="text-lg font-bold text-warm-tan mb-3">Eliminar canción</h2>
            <p className="text-sm mb-6" style={{ color: 'var(--text-secondary)' }}>
              ¿Estás seguro de que querés eliminar <span className="text-warm-tan font-medium">{song.title}</span>?
            </p>
            <div className="flex gap-3">
              <button
                onClick={deleteSong}
                className="btn-cozy flex-1 bg-red-500 hover:bg-red-600 text-white font-medium px-5 py-3 transition-all"
              >
                Eliminar
              </button>
              <button
                onClick={() => setShowDelete(false)}
                className="btn-cozy px-6 py-3 transition-colors"
                style={{ border: '1px solid var(--border-color)', color: 'var(--text-secondary)' }}
              >
                Cancelar
              </button>
            </div>
          </div>
        </Modal>
      )}
    </main>
  );
}
