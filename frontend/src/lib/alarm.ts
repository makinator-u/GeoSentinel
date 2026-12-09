let audioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) {
    audioCtx = new Ctx();
  }
  if (audioCtx.state === "suspended") {
    audioCtx.resume().catch(() => {
      // Ignore autoplay blocks until user interaction
    });
  }
  return audioCtx;
}

export function unlockAlarmAudio(): void {
  getAudioContext();
}

/**
 * Two-tone chime for Out-of-Safe-Zone breach (ORANGE alert, repeats every cycle).
 */
export function playOrangeAlertPing(): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    const tones = [
      { freq: 660, start: 0, dur: 0.14 },
      { freq: 880, start: 0.16, dur: 0.2 },
    ];
    for (const t of tones) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(t.freq, now + t.start);
      gain.gain.setValueAtTime(0.001, now + t.start);
      gain.gain.exponentialRampToValueAtTime(0.14, now + t.start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + t.start + t.dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + t.start);
      osc.stop(now + t.start + t.dur + 0.02);
    }
  } catch {
    // Ignore audio synthesis errors
  }
}

/**
 * Urgent repeating double-pulse alarm for Restricted Zone breach (RED alarm).
 */
export function playRedAlarmPing(): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    const pulses = [
      { freq: 920, start: 0, dur: 0.12 },
      { freq: 620, start: 0.13, dur: 0.12 },
      { freq: 920, start: 0.28, dur: 0.14 },
    ];
    for (const p of pulses) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "square";
      osc.frequency.setValueAtTime(p.freq, now + p.start);
      gain.gain.setValueAtTime(0.001, now + p.start);
      gain.gain.exponentialRampToValueAtTime(0.1, now + p.start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, now + p.start + p.dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + p.start);
      osc.stop(now + p.start + p.dur + 0.02);
    }
  } catch {
    // Ignore audio synthesis errors
  }
}
