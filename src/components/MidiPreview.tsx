import { useEffect, useMemo, useRef, useState } from "react";
import { useStudio } from "../store/useStudio";
import type { FileEntry } from "../lib/types";
import { formatDuration } from "../lib/format";
import { Icon } from "./icons";
import { MediaPlaylist } from "./MediaPlaylist";

interface MidiNote {
  midi: number;
  start: number;
  end: number;
  vel: number;
  ch: number;
}

interface ParsedMidi {
  notes: MidiNote[];
  duration: number;
}

interface RawNote {
  midi: number;
  startTick: number;
  endTick: number;
  vel: number;
  ch: number;
}

/** Parse a Standard MIDI File into timed notes (seconds). Covers formats 0 and 1. */
function parseMidi(buf: ArrayBuffer): ParsedMidi {
  const u8 = new Uint8Array(buf);
  const dv = new DataView(buf);
  const tag = (p: number) => String.fromCharCode(u8[p], u8[p + 1], u8[p + 2], u8[p + 3]);
  if (u8.length < 14 || tag(0) !== "MThd") throw new Error("MIDIファイルではありません");
  const ntrks = dv.getUint16(10);
  const division = dv.getUint16(12);
  if (division & 0x8000) throw new Error("SMPTE形式のMIDIは未対応です");
  const ppq = division || 480;

  const tempos: { tick: number; us: number }[] = [];
  const rawNotes: RawNote[] = [];
  let pos = 8 + dv.getUint32(4);
  let maxTick = 0;

  for (let t = 0; t < ntrks && pos + 8 <= u8.length; t++) {
    if (tag(pos) !== "MTrk") {
      // Skip a non-track chunk by its declared length.
      pos += 8 + dv.getUint32(pos + 4);
      continue;
    }
    const len = dv.getUint32(pos + 4);
    const end = Math.min(u8.length, pos + 8 + len);
    let i = pos + 8;
    let tick = 0;
    let running = 0;
    const active = new Map<number, { tick: number; vel: number; ch: number }>();
    const readVar = () => {
      let v = 0;
      for (;;) {
        if (i >= end) return v;
        const b = u8[i++];
        v = (v << 7) | (b & 0x7f);
        if (!(b & 0x80)) break;
      }
      return v;
    };
    while (i < end) {
      tick += readVar();
      if (tick > maxTick) maxTick = tick;
      if (i >= end) break;
      let status = u8[i];
      if (status & 0x80) {
        i++;
        if (status < 0xf0) running = status;
      } else {
        status = running;
      }
      if (status === 0xff) {
        // Meta event
        const type = u8[i++];
        const mlen = readVar();
        if (type === 0x51 && mlen === 3) {
          const us = (u8[i] << 16) | (u8[i + 1] << 8) | u8[i + 2];
          tempos.push({ tick, us });
        }
        i += mlen;
        running = 0;
        continue;
      }
      if (status === 0xf0 || status === 0xf7) {
        const slen = readVar();
        i += slen;
        running = 0;
        continue;
      }
      const type = status & 0xf0;
      const ch = status & 0x0f;
      const need = type === 0xc0 || type === 0xd0 ? 1 : 2;
      if (i + need > end) break;
      const d1 = u8[i];
      const d2 = need === 2 ? u8[i + 1] : 0;
      i += need;
      if (type === 0x90 && d2 > 0) {
        active.set(ch * 128 + d1, { tick, vel: d2, ch });
      } else if (type === 0x80 || (type === 0x90 && d2 === 0)) {
        const key = ch * 128 + d1;
        const on = active.get(key);
        if (on) {
          rawNotes.push({ midi: d1, startTick: on.tick, endTick: Math.max(tick, on.tick + 1), vel: on.vel, ch });
          active.delete(key);
        }
      }
    }
    for (const [key, on] of active) {
      rawNotes.push({
        midi: key % 128,
        startTick: on.tick,
        endTick: Math.max(tick, on.tick + 1),
        vel: on.vel,
        ch: on.ch,
      });
    }
    pos = end;
  }

  // Tempo map: sorted tempo changes with precomputed start time.
  tempos.sort((a, b) => a.tick - b.tick);
  const segs: { tick: number; sec: number; us: number }[] = [];
  {
    let prevTick = 0;
    let prevSec = 0;
    let curUs = 500000;
    if (!tempos.length || tempos[0].tick > 0) segs.push({ tick: 0, sec: 0, us: curUs });
    for (const t of tempos) {
      const sec = prevSec + ((t.tick - prevTick) * curUs) / (1e6 * ppq);
      const last = segs[segs.length - 1];
      if (last && last.tick === t.tick) {
        last.us = t.us;
      } else {
        segs.push({ tick: t.tick, sec, us: t.us });
      }
      prevTick = t.tick;
      prevSec = sec;
      curUs = t.us;
    }
  }
  const tickToSec = (tick: number) => {
    let lo = 0;
    let hi = segs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (segs[mid].tick <= tick) lo = mid;
      else hi = mid - 1;
    }
    const s = segs[lo];
    return s.sec + ((tick - s.tick) * s.us) / (1e6 * ppq);
  };

  const notes: MidiNote[] = rawNotes
    .map((n) => ({
      midi: n.midi,
      start: tickToSec(n.startTick),
      end: tickToSec(n.endTick),
      vel: n.vel,
      ch: n.ch,
    }))
    .filter((n) => n.end > n.start)
    .sort((a, b) => a.start - b.start);
  const duration = Math.max(0, ...notes.map((n) => n.end), tickToSec(maxTick));
  return { notes, duration };
}

const BLACK_KEYS = new Set([1, 3, 6, 8, 10]);

export function MidiPreview({
  entry,
  playlist,
  onPlayEntry,
  autoPlay,
}: {
  entry: FileEntry;
  playlist: FileEntry[];
  onPlayEntry: (path: string) => void;
  autoPlay: boolean;
}) {
  const api = useStudio((s) => s.api)!;
  const url = api.fileUrl(entry.path);
  const [parsed, setParsed] = useState<ParsedMidi | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(false);
  const [showPlaylist, setShowPlaylist] = useState(true);
  const [time, setTime] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  const playingRef = useRef(false);
  const loopRef = useRef(false);
  const timeRef = useRef(0);
  const nextNoteRef = useRef(0);
  const lastTsRef = useRef(0);
  const uiTickRef = useRef(0);
  const dirtyRef = useRef(true);
  const ctxRef = useRef<AudioContext | null>(null);
  const oscsRef = useRef<Set<OscillatorNode>>(new Set());
  const autoPlayRef = useRef(autoPlay);
  autoPlayRef.current = autoPlay;
  const entryRef = useRef(entry);
  entryRef.current = entry;
  const playlistRef = useRef(playlist);
  playlistRef.current = playlist;
  const onPlayEntryRef = useRef(onPlayEntry);
  onPlayEntryRef.current = onPlayEntry;

  useEffect(() => {
    loopRef.current = loop;
  }, [loop]);

  useEffect(() => {
    let alive = true;
    setParsed(null);
    setError(null);
    setPlaying(false);
    playingRef.current = false;
    timeRef.current = 0;
    setTime(0);
    nextNoteRef.current = 0;
    stopAll();
    fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error("MIDIファイルを読み込めませんでした");
        return res.arrayBuffer();
      })
      .then((buf) => {
        if (!alive) return;
        const p = parseMidi(buf);
        if (!p.notes.length) throw new Error("再生できる音符がありません");
        if (autoPlayRef.current) {
          ensureCtx();
          nextNoteRef.current = 0;
          lastTsRef.current = performance.now();
          playingRef.current = true;
          setPlaying(true);
        }
        setParsed(p);
      })
      .catch((err) => {
        if (alive) setError((err as Error).message || "MIDIファイルを読み込めませんでした");
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  useEffect(() => {
    return () => {
      stopAll();
      void ctxRef.current?.close().catch(() => {});
      ctxRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function stopAll() {
    for (const osc of oscsRef.current) {
      try {
        osc.stop();
      } catch {
        /* already stopped */
      }
    }
    oscsRef.current.clear();
  }

  const lowerBound = (notes: MidiNote[], t: number) => {
    let lo = 0;
    let hi = notes.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (notes[mid].start < t - 0.001) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

  const draw = (t: number) => {
    const canvas = canvasRef.current;
    if (!canvas || !parsed) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#0d0f13";
    ctx.fillRect(0, 0, w, h);

    let lo = 127;
    let hi = 0;
    for (const n of parsed.notes) {
      if (n.midi < lo) lo = n.midi;
      if (n.midi > hi) hi = n.midi;
    }
    lo = Math.max(0, lo - 2);
    hi = Math.min(127, hi + 2);
    if (hi - lo < 24) {
      const pad = Math.ceil((24 - (hi - lo)) / 2);
      lo = Math.max(0, lo - pad);
      hi = Math.min(127, lo + 24);
    }
    const notesRange = hi - lo + 1;
    const keyStrip = 22;
    const hitY = h - keyStrip;
    const colW = w / notesRange;
    const xOf = (midi: number) => (midi - lo) * colW;

    // Pitch lanes
    for (let m = lo; m <= hi; m++) {
      if (BLACK_KEYS.has(m % 12)) {
        ctx.fillStyle = "rgba(255,255,255,0.025)";
        ctx.fillRect(xOf(m), 0, colW, hitY);
      }
      if (m % 12 === 0) {
        ctx.fillStyle = "rgba(255,255,255,0.10)";
        ctx.fillRect(xOf(m), 0, 1, hitY);
      }
    }

    const lookAhead = 3.5;
    const pps = hitY / lookAhead;
    // Time grid: one-second lines scrolling down.
    ctx.strokeStyle = "rgba(255,255,255,0.06)";
    ctx.lineWidth = 1;
    const firstSec = Math.ceil(t);
    for (let sec = firstSec; sec <= t + lookAhead; sec++) {
      const y = hitY - (sec - t) * pps;
      ctx.beginPath();
      ctx.moveTo(0, Math.round(y) + 0.5);
      ctx.lineTo(w, Math.round(y) + 0.5);
      ctx.stroke();
    }

    // Falling notes: each note falls from the top toward the hit line at the bottom.
    // A note spans from its end time (upper edge) to its start time (lower edge).
    for (const n of parsed.notes) {
      const yStart = hitY - (n.start - t) * pps;
      const yEnd = hitY - (n.end - t) * pps;
      if (yStart < -16) break; // start is above the screen: the rest start even later
      if (yEnd > hitY + 8) continue; // ended below the hit line (in the past)
      const bottom = Math.min(hitY, yStart);
      const top = Math.max(-4, yEnd);
      const height = Math.max(3, bottom - top);
      const active = n.start <= t && t < n.end;
      const hue = (n.ch * 67 + 205) % 360;
      const nx = xOf(n.midi) + 0.7;
      const nw = Math.max(2, colW - 1.4);
      ctx.fillStyle = active
        ? `hsla(${hue}, 95%, 72%, 0.98)`
        : `hsla(${hue}, 85%, 62%, 0.86)`;
      if (active) {
        ctx.save();
        ctx.shadowColor = `hsla(${hue}, 95%, 65%, 0.9)`;
        ctx.shadowBlur = 10;
        ctx.fillRect(nx, bottom - height, nw, height);
        ctx.restore();
      } else {
        ctx.fillRect(nx, bottom - height, nw, height);
      }
    }

    // Hit line + keyboard strip at the bottom.
    ctx.fillStyle = "#0a0c11";
    ctx.fillRect(0, hitY, w, keyStrip);
    for (let m = lo; m <= hi; m++) {
      const black = BLACK_KEYS.has(m % 12);
      ctx.fillStyle = black ? "#1b2029" : "#e8edf6";
      ctx.fillRect(xOf(m) + 0.3, hitY + 1, Math.max(1, colW - 0.6), keyStrip - 2);
      if (m % 12 === 0 && colW >= 9) {
        ctx.fillStyle = "#7e8aa0";
        ctx.font = "9px sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(`C${Math.floor(m / 12) - 1}`, xOf(m) + colW / 2, hitY + keyStrip - 6);
      }
    }
    ctx.fillStyle = "rgba(201,139,255,0.9)";
    ctx.fillRect(0, hitY - 1, w, 1.5);
  };

  // Main animation + playback loop.
  useEffect(() => {
    if (!parsed) return;
    let raf = 0;
    let lastW = 0;
    let lastH = 0;
    dirtyRef.current = true;
    lastTsRef.current = performance.now();
    const schedule = () => {
      const ctx = ctxRef.current;
      if (!ctx) return;
      const notes = parsed.notes;
      while (nextNoteRef.current < notes.length) {
        const n = notes[nextNoteRef.current];
        const delay = n.start - timeRef.current;
        if (delay > 0.12) break;
        nextNoteRef.current++;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "triangle";
        osc.frequency.value = 440 * Math.pow(2, (n.midi - 69) / 12);
        const t0 = ctx.currentTime + Math.max(0, delay);
        const dur = Math.max(0.06, n.end - n.start);
        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.linearRampToValueAtTime(0.16 * (n.vel / 127), t0 + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t0);
        osc.stop(t0 + dur + 0.05);
        oscsRef.current.add(osc);
        osc.onended = () => oscsRef.current.delete(osc);
      }
    };
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - lastTsRef.current) / 1000);
      lastTsRef.current = now;
      if (playingRef.current) {
        let t = timeRef.current + dt;
        if (t >= parsed.duration) {
          if (loopRef.current) {
            t = 0;
            nextNoteRef.current = 0;
            stopAll();
          } else {
            t = parsed.duration;
            playingRef.current = false;
            setPlaying(false);
            setTime(t);
            stopAll();
            const pl = playlistRef.current;
            const current = entryRef.current;
            const i = pl.findIndex((p) => p.path === current.path);
            const next = pl[(i + 1) % pl.length];
            if (pl.length > 1 && i >= 0 && next && next.path !== current.path) {
              onPlayEntryRef.current(next.path);
            }
          }
        }
        timeRef.current = t;
        if (playingRef.current) schedule();
      }
      // Repaint only while playing, after a seek/state change, or when the canvas resized.
      const canvas = canvasRef.current;
      const w = canvas?.clientWidth || 0;
      const h = canvas?.clientHeight || 0;
      const resized = w !== lastW || h !== lastH;
      if (playingRef.current || dirtyRef.current || resized) {
        lastW = w;
        lastH = h;
        dirtyRef.current = false;
        draw(timeRef.current);
      }
      if (playingRef.current && now - uiTickRef.current > 100) {
        uiTickRef.current = now;
        setTime(timeRef.current);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parsed]);

  const ensureCtx = () => {
    if (!ctxRef.current) {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (Ctx) {
        try {
          ctxRef.current = new Ctx();
        } catch {
          ctxRef.current = null;
        }
      }
    }
    if (ctxRef.current && ctxRef.current.state === "suspended") void ctxRef.current.resume().catch(() => {});
    return ctxRef.current;
  };

  const toggle = () => {
    if (!parsed) return;
    if (playingRef.current) {
      playingRef.current = false;
      setPlaying(false);
      stopAll();
      return;
    }
    ensureCtx();
    if (timeRef.current >= parsed.duration - 0.01) timeRef.current = 0;
    if (!oscsRef.current.size) nextNoteRef.current = lowerBound(parsed.notes, timeRef.current);
    lastTsRef.current = performance.now();
    playingRef.current = true;
    setPlaying(true);
    setTime(timeRef.current);
  };

  useEffect(() => {
    const onToggle = () => toggle();
    window.addEventListener("studio:preview-play-pause", onToggle);
    return () => window.removeEventListener("studio:preview-play-pause", onToggle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parsed]);

  const seek = (v: number) => {
    stopAll();
    timeRef.current = v;
    dirtyRef.current = true;
    setTime(v);
    if (parsed) nextNoteRef.current = lowerBound(parsed.notes, v);
    lastTsRef.current = performance.now();
  };

  const facts = useMemo(() => {
    if (!parsed) return null;
    const pitches = new Set(parsed.notes.map((n) => n.midi));
    return { count: parsed.notes.length, pitches: pitches.size, duration: parsed.duration };
  }, [parsed]);

  return (
    <div className="midi-wrap" ref={wrapRef}>
      <div className="midi-stage">
        {error ? (
          <div className="media-error">{error}</div>
        ) : parsed ? (
          <canvas ref={canvasRef} className="midi-canvas" onClick={toggle} />
        ) : (
          <div className="media-loading">
            <span className="spinner" /> MIDIを解析中…
          </div>
        )}
      </div>
      <div className="midi-controls">
        <button className="btn primary small" onClick={toggle} disabled={!parsed}>
          <Icon name={playing ? "pause" : "play"} size={14} /> {playing ? "一時停止" : "再生"}
        </button>
        <span className="mono time">
          {formatDuration(time)} / {formatDuration(parsed?.duration)}
        </span>
        <input
          className="seek"
          type="range"
          min={0}
          max={parsed?.duration || 0}
          step={0.01}
          value={Math.min(time, parsed?.duration || 0)}
          disabled={!parsed}
          onChange={(e) => seek(Number(e.target.value))}
        />
        <button
          className={`btn ghost small ${loop ? "active" : ""}`}
          onClick={() => setLoop((v) => !v)}
          title="繰り返し再生"
        >
          <Icon name="loop" size={13} /> ループ
        </button>
        <button
          className={`btn ghost small ${showPlaylist ? "active" : ""}`}
          onClick={() => setShowPlaylist((v) => !v)}
          title="プレイリスト"
        >
          プレイリスト
        </button>
      </div>
      {showPlaylist ? (
        <MediaPlaylist playlist={playlist} currentPath={entry.path} onPick={onPlayEntry} />
      ) : null}
      {facts ? (
        <div className="media-facts">
          <span>音符 {facts.count}</span>
          <span>音域 {facts.pitches}音</span>
          <span>{formatDuration(facts.duration)}</span>
          <span>{entry.ext.toUpperCase()}</span>
        </div>
      ) : null}
      <p className="muted small midi-hint">譜面は上から下へ流れ、下の鍵盤ラインで音符が鳴ります。</p>
    </div>
  );
}
