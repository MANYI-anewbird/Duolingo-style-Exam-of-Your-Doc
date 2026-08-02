let audioCtx: AudioContext | null = null;
let muted = false;

export function setSoundMuted(value: boolean) {
  muted = value;
}

export function isSoundMuted() {
  return muted;
}

function ctx(): AudioContext | null {
  if (typeof window === "undefined" || muted) return null;
  try {
    if (!audioCtx) {
      const Ctx =
        window.AudioContext ||
        (window as typeof window & { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!Ctx) return null;
      audioCtx = new Ctx();
    }
    if (audioCtx.state === "suspended") void audioCtx.resume();
    return audioCtx;
  } catch {
    return null;
  }
}

function tone(
  frequency: number,
  start: number,
  duration: number,
  type: OscillatorType = "sine",
  gain = 0.08,
) {
  const ac = ctx();
  if (!ac) return;
  const osc = ac.createOscillator();
  const g = ac.createGain();
  osc.type = type;
  osc.frequency.value = frequency;
  g.gain.setValueAtTime(0.0001, ac.currentTime + start);
  g.gain.exponentialRampToValueAtTime(gain, ac.currentTime + start + 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + start + duration);
  osc.connect(g);
  g.connect(ac.destination);
  osc.start(ac.currentTime + start);
  osc.stop(ac.currentTime + start + duration + 0.02);
}

export function playTap() {
  tone(640, 0, 0.05, "triangle", 0.04);
}

export function playCorrect() {
  tone(587.33, 0, 0.09, "triangle", 0.1);
  tone(880, 0.05, 0.12, "sine", 0.11);
  tone(1174.66, 0.11, 0.16, "triangle", 0.08);
  tone(1567.98, 0.18, 0.2, "sine", 0.05);
  tone(2093, 0.22, 0.1, "square", 0.02);
}

export function playWrong() {
  tone(220, 0, 0.16, "sawtooth", 0.05);
  tone(180, 0.1, 0.22, "sawtooth", 0.045);
}

export function playComplete() {
  tone(392, 0, 0.12, "sine", 0.08);
  tone(523.25, 0.1, 0.14, "sine", 0.08);
  tone(659.25, 0.2, 0.16, "sine", 0.09);
  tone(783.99, 0.32, 0.28, "triangle", 0.1);
}

export function playXp() {
  tone(988, 0, 0.07, "triangle", 0.055);
  tone(1318.5, 0.05, 0.1, "triangle", 0.05);
  tone(1760, 0.1, 0.12, "sine", 0.035);
}
