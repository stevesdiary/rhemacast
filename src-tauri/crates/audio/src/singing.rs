//! "Does this voice sound sung?" — a soft signal computed from live audio frames.
//!
//! Singing holds steady pitches for a few tenths of a second; speech glides
//! around. The detector tracks pitch frame by frame, measures how much voiced
//! time sits on steady notes over a rolling window, and smooths that into a
//! 0–1 score. Pure Rust, no model, nothing stored.

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;

const MIN_HZ: f32 = 80.0;
const MAX_HZ: f32 = 1000.0;
/// Frames quieter than this (RMS, full scale = 1.0) carry no usable pitch.
const RMS_FLOOR: f32 = 0.01;
/// YIN: a dip in the normalised difference below this counts as a period.
const YIN_THRESHOLD: f32 = 0.15;

/// Analysis frame and hop in samples (64 ms window, 32 ms hop at 16 kHz).
const FRAME: usize = 1024;
const HOP: usize = 512;
/// Rolling window of hops the score is computed over (about 2 s).
const WINDOW_HOPS: usize = 64;
/// A note counts as held once pitch stays steady for this many hops (about 256 ms).
const MIN_STEADY_HOPS: usize = 8;
/// Pitch may wander this far (cents) from the run's mean and still be "steady".
const STEADY_CENTS: f32 = 60.0;
/// Share of the window that must be voiced before the score can reach 1.
const FULL_VOICED_SHARE: f32 = 0.3;
/// Smoothing: how far each hop moves the score toward its raw value.
const SMOOTHING: f32 = 0.15;

/// Estimate the pitch of one analysis frame in Hz (80..=1000), or `None` when
/// the frame is unvoiced, too quiet, or has no clear period.
pub fn estimate_pitch(frame: &[f32], sample_rate: u32) -> Option<f32> {
    let n = frame.len();
    let sr = sample_rate as f32;
    let min_lag = (sr / MAX_HZ).floor().max(2.0) as usize;
    let max_lag = ((sr / MIN_HZ).ceil() as usize).min(n / 2);
    if n < 2 * min_lag || max_lag <= min_lag + 1 {
        return None;
    }

    // Remove DC so constant offsets never look like a signal.
    let mean = frame.iter().sum::<f32>() / n as f32;
    let x: Vec<f32> = frame.iter().map(|v| v - mean).collect();
    let rms = (x.iter().map(|v| v * v).sum::<f32>() / n as f32).sqrt();
    if !rms.is_finite() || rms < RMS_FLOOR {
        return None;
    }

    // YIN difference function and cumulative-mean normalisation.
    let window = n - max_lag;
    let mut cmnd = vec![1.0f32; max_lag + 1];
    let mut running = 0.0f32;
    for tau in 1..=max_lag {
        let mut d = 0.0f32;
        for i in 0..window {
            let diff = x[i] - x[i + tau];
            d += diff * diff;
        }
        running += d;
        cmnd[tau] = if running > 0.0 { d * tau as f32 / running } else { 1.0 };
    }

    // First dip under the threshold, then walk to the bottom of that dip.
    let mut tau = min_lag;
    while tau < max_lag {
        if cmnd[tau] < YIN_THRESHOLD {
            while tau + 1 < max_lag && cmnd[tau + 1] < cmnd[tau] {
                tau += 1;
            }
            // Parabolic interpolation for sub-sample accuracy.
            let (a, b, c) = (cmnd[tau - 1], cmnd[tau], cmnd[(tau + 1).min(max_lag)]);
            let denom = a - 2.0 * b + c;
            let shift = if denom.abs() > f32::EPSILON { 0.5 * (a - c) / denom } else { 0.0 };
            let period = tau as f32 + shift.clamp(-1.0, 1.0);
            let hz = sr / period;
            return (hz.is_finite() && (MIN_HZ..=MAX_HZ).contains(&hz)).then_some(hz);
        }
        tau += 1;
    }
    None
}

/// Rolling "sounds sung" score from a stream of `i16` mono frames.
pub struct SingingDetector {
    sample_rate: u32,
    pending: Vec<f32>,
    /// Pitch in cents (relative to 1 Hz) per hop, `None` when unvoiced.
    history: std::collections::VecDeque<Option<f32>>,
    score: f32,
}

impl SingingDetector {
    pub fn new(sample_rate: u32) -> Self {
        Self {
            sample_rate,
            pending: Vec::with_capacity(FRAME * 2),
            history: std::collections::VecDeque::with_capacity(WINDOW_HOPS + 1),
            score: 0.0,
        }
    }

    /// Feed any number of samples (including none); length need not be constant.
    pub fn push_frame(&mut self, samples: &[i16]) {
        self.pending
            .extend(samples.iter().map(|v| *v as f32 / i16::MAX as f32));
        while self.pending.len() >= FRAME {
            let pitch = estimate_pitch(&self.pending[..FRAME], self.sample_rate)
                .map(|hz| 1200.0 * hz.log2());
            self.pending.drain(..HOP);
            self.history.push_back(pitch);
            if self.history.len() > WINDOW_HOPS {
                self.history.pop_front();
            }
            let raw = self.raw_score();
            self.score += SMOOTHING * (raw - self.score);
            self.score = self.score.clamp(0.0, 1.0);
        }
    }

    /// Smoothed score in `0.0..=1.0`.
    pub fn score(&self) -> f32 {
        if self.score.is_finite() {
            self.score.clamp(0.0, 1.0)
        } else {
            0.0
        }
    }

    pub fn reset(&mut self) {
        self.pending.clear();
        self.history.clear();
        self.score = 0.0;
    }

    /// Share of voiced time spent on held notes, scaled down when little of the
    /// window is voiced at all.
    fn raw_score(&self) -> f32 {
        let voiced = self.history.iter().filter(|p| p.is_some()).count();
        if voiced == 0 {
            return 0.0;
        }
        let mut steady = 0usize;
        let mut run: Vec<f32> = Vec::new();
        let flush = |run: &mut Vec<f32>, steady: &mut usize| {
            if run.len() >= MIN_STEADY_HOPS {
                *steady += run.len();
            }
            run.clear();
        };
        for p in &self.history {
            match p {
                None => flush(&mut run, &mut steady),
                Some(c) => {
                    let mean = if run.is_empty() { *c } else { run.iter().sum::<f32>() / run.len() as f32 };
                    if (c - mean).abs() > STEADY_CENTS {
                        flush(&mut run, &mut steady);
                    }
                    run.push(*c);
                }
            }
        }
        flush(&mut run, &mut steady);

        let steady_share = steady as f32 / voiced as f32;
        let voiced_share = voiced as f32 / WINDOW_HOPS as f32;
        steady_share * (voiced_share / FULL_VOICED_SHARE).min(1.0)
    }
}

/// A score shared between the audio thread (writer) and detection (reader).
#[derive(Clone, Default)]
pub struct SharedSingingScore(Arc<AtomicU32>);

impl SharedSingingScore {
    pub fn set(&self, v: f32) {
        let v = if v.is_finite() { v.clamp(0.0, 1.0) } else { 0.0 };
        self.0.store(v.to_bits(), Ordering::Relaxed);
    }
    pub fn get(&self) -> f32 {
        f32::from_bits(self.0.load(Ordering::Relaxed))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SR: u32 = 16_000;

    /// Phase-continuous tone whose frequency follows `freq(t)`.
    fn synth(secs: f32, amp: f32, freq: impl Fn(f32) -> f32) -> Vec<i16> {
        let n = (secs * SR as f32) as usize;
        let mut phase = 0.0f32;
        (0..n)
            .map(|i| {
                let t = i as f32 / SR as f32;
                phase += 2.0 * std::f32::consts::PI * freq(t) / SR as f32;
                (phase.sin() * amp * i16::MAX as f32) as i16
            })
            .collect()
    }

    fn as_f32(s: &[i16]) -> Vec<f32> {
        s.iter().map(|v| *v as f32 / i16::MAX as f32).collect()
    }

    fn feed(det: &mut SingingDetector, samples: &[i16]) {
        for chunk in samples.chunks(1024) {
            det.push_frame(chunk);
        }
    }

    /// Held notes (0.5 s each) with light vibrato.
    fn melody(secs: f32) -> Vec<i16> {
        let notes = [220.0, 261.6, 329.6, 293.7, 196.0, 220.0];
        synth(secs, 0.4, |t| {
            let note = notes[((t / 0.5) as usize) % notes.len()];
            note * (1.0 + 0.015 * (2.0 * std::f32::consts::PI * 5.5 * t).sin())
        })
    }

    /// Speech-like: pitch constantly sweeping up and down, amplitude wobbling.
    fn glides(secs: f32) -> Vec<i16> {
        synth(secs, 0.3, |t| {
            let phase = (t / 0.25).fract();
            let up = ((t / 0.25) as usize) % 2 == 0;
            let x = if up { phase } else { 1.0 - phase };
            100.0 + 90.0 * x + 8.0 * (t * 7.0).sin()
        })
    }

    #[test]
    fn pitch_of_sine_is_estimated_within_2_percent() {
        for hz in [220.0f32, 440.0] {
            let frame = as_f32(&synth(0.064, 0.5, |_| hz));
            let f = estimate_pitch(&frame[..1024.min(frame.len())], SR).expect("voiced");
            assert!((f - hz).abs() / hz < 0.02, "{hz} Hz estimated as {f}");
        }
    }

    #[test]
    fn noise_and_silence_have_no_pitch() {
        let mut seed = 12345u32;
        let noise: Vec<f32> = (0..1024)
            .map(|_| {
                seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                ((seed >> 8) as f32 / (1u32 << 24) as f32 - 0.5) * 0.6
            })
            .collect();
        assert_eq!(estimate_pitch(&noise, SR), None);
        assert_eq!(estimate_pitch(&vec![0.0; 1024], SR), None);
    }

    #[test]
    fn held_notes_melody_scores_high() {
        let mut det = SingingDetector::new(SR);
        feed(&mut det, &melody(6.0));
        assert!(det.score() > 0.7, "score {}", det.score());
    }

    #[test]
    fn speech_like_glides_score_low() {
        let mut det = SingingDetector::new(SR);
        feed(&mut det, &glides(6.0));
        assert!(det.score() < 0.35, "score {}", det.score());
    }

    #[test]
    fn silence_scores_zero() {
        let mut det = SingingDetector::new(SR);
        feed(&mut det, &vec![0i16; 3 * SR as usize]);
        assert!(det.score() < 0.05, "score {}", det.score());
    }

    #[test]
    fn score_decays_after_singing_stops() {
        let mut det = SingingDetector::new(SR);
        feed(&mut det, &melody(4.0));
        assert!(det.score() > 0.5);
        feed(&mut det, &vec![0i16; 3 * SR as usize]);
        assert!(det.score() < 0.2, "score {}", det.score());
    }

    #[test]
    fn odd_frames_never_panic() {
        let mut det = SingingDetector::new(SR);
        let alternating: Vec<i16> = (0..2048)
            .map(|i| if i % 2 == 0 { i16::MAX } else { i16::MIN })
            .collect();
        let frames: Vec<Vec<i16>> = vec![
            vec![],
            vec![5],
            vec![1, -1, 2, -2, 3, -3, 4],
            vec![1000; 333],
            vec![i16::MAX; 4096],
            vec![i16::MIN; 4096],
            alternating,
        ];
        for f in &frames {
            det.push_frame(f);
            let s = det.score();
            assert!((0.0..=1.0).contains(&s), "score {s}");
        }
    }

    #[test]
    fn shared_score_roundtrip_and_clamp() {
        let s = SharedSingingScore::default();
        assert_eq!(s.get(), 0.0);
        s.set(0.42);
        assert_eq!(s.get(), 0.42);
        s.set(3.0);
        assert_eq!(s.get(), 1.0);
        s.set(-1.0);
        assert_eq!(s.get(), 0.0);
        s.set(f32::NAN);
        assert_eq!(s.get(), 0.0);
    }
}
