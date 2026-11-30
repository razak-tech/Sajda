use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;

static PLAYBACK: Mutex<()> = Mutex::const_new(());

async fn play_in_order(
    playback: impl FnOnce() -> Result<(), String> + Send + 'static,
) -> Result<(), String> {
    // Keep the playback slot reserved until the prayer reminder finishes.
    let slot = PLAYBACK.lock().await;
    tauri::async_runtime::spawn_blocking(move || {
        let _slot = slot;
        playback()
    })
    .await
    .map_err(|error| error.to_string())?
}

#[derive(Clone, Copy, Default, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Sound {
    #[default]
    Chime,
    Soft,
    DeepChime,
    LevelUp,
    Notification,
    Glass,
    Echo,
    WarmBell,
    BrightPing,
    GentleRise,
    Silent,
}

#[tauri::command]
pub async fn preview_sound(sound: Sound) -> Result<(), String> {
    if matches!(sound, Sound::Silent) {
        return Ok(());
    }
    play_in_order(move || play(sound)).await
}

#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum EdgeSound {
    Expand,
    Retract,
    Tab,
    Tick,
    Slide,
    Press,
    Select,
    Enable,
    Disable,
}

#[cfg(windows)]
struct EdgePlayback {
    sequence: u64,
    active: Option<EdgeSound>,
    slide: Option<SliderLoop>,
}

#[cfg(windows)]
struct SliderLoop {
    started_at: u64,
    renewed_at: std::time::Instant,
}

#[cfg(windows)]
static EDGE_PLAYBACK: std::sync::Mutex<EdgePlayback> = std::sync::Mutex::new(EdgePlayback {
    sequence: 0,
    active: None,
    slide: None,
});

#[cfg(windows)]
const SLIDER_IDLE_TIMEOUT: std::time::Duration = std::time::Duration::from_millis(82);

#[tauri::command]
pub fn edge_sound(effect: Option<EdgeSound>, sequence: u64) -> Result<(), String> {
    update_edge_playback(effect, sequence)
}

#[cfg(windows)]
fn update_edge_playback(effect: Option<EdgeSound>, sequence: u64) -> Result<(), String> {
    use std::{ptr::null_mut, time::Instant};
    use windows_sys::Win32::Media::Audio::{
        PlaySoundW, SND_ASYNC, SND_LOOP, SND_MEMORY, SND_NODEFAULT,
    };

    let mut playback = EDGE_PLAYBACK.lock().map_err(|error| error.to_string())?;
    if sequence <= playback.sequence {
        return Ok(());
    }
    // A release or newer action supersedes older feedback even if IPC arrives out of order.
    playback.sequence = sequence;
    let Ok(_slot) = PLAYBACK.try_lock() else {
        playback.active = None;
        playback.slide = None;
        return Ok(());
    };
    if effect == Some(EdgeSound::Slide) {
        if let Some(slide) = &mut playback.slide {
            slide.renewed_at = Instant::now();
            return Ok(());
        }
    }

    let played = match effect {
        Some(effect) => {
            // The WAV is embedded and stays valid after asynchronous playback starts.
            let wave = edge_wave(effect);
            let mut flags = SND_ASYNC | SND_MEMORY | SND_NODEFAULT;
            if effect == EdgeSound::Slide {
                flags |= SND_LOOP;
            }
            unsafe { PlaySoundW(wave.as_ptr().cast(), null_mut(), flags) }
        }
        None if matches!(playback.active, Some(EdgeSound::Tick | EdgeSound::Slide)) => {
            // A slider release must never interrupt another effect or a prayer reminder.
            stop_interface_sound()
        }
        None => return Ok(()),
    };
    playback.active = (played != 0).then_some(effect).flatten();
    playback.slide = None;
    if playback.active == Some(EdgeSound::Slide) {
        playback.slide = Some(SliderLoop {
            started_at: sequence,
            renewed_at: Instant::now(),
        });
        tauri::async_runtime::spawn(stop_idle_slider_loop(sequence));
    }
    (played != 0)
        .then_some(())
        .ok_or_else(|| "Could not update interface sound".into())
}

#[cfg(windows)]
fn stop_interface_sound() -> i32 {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::Media::Audio::PlaySoundW;

    unsafe { PlaySoundW(null(), null_mut(), 0) }
}

#[cfg(windows)]
async fn stop_idle_slider_loop(started_at: u64) {
    let mut delay = SLIDER_IDLE_TIMEOUT;
    loop {
        tokio::time::sleep(delay).await;
        let Ok(mut playback) = EDGE_PLAYBACK.lock() else {
            return;
        };
        let Some(slide) = playback
            .slide
            .as_ref()
            .filter(|slide| slide.started_at == started_at)
        else {
            return;
        };
        delay = SLIDER_IDLE_TIMEOUT.saturating_sub(slide.renewed_at.elapsed());
        if delay.is_zero() {
            if let Ok(_slot) = PLAYBACK.try_lock() {
                stop_interface_sound();
            }
            playback.active = None;
            playback.slide = None;
            return;
        }
    }
}

#[cfg(windows)]
fn play(sound: Sound) -> Result<(), String> {
    use Voice::{Bell, Marimba, Pluck};

    match sound {
        Sound::Chime => play_phrase(&[
            (Marimba, C5, 0.000, 0.150),
            (Bell, E5, 0.130, 0.150),
            (Bell, G5, 0.260, 0.200),
            (Bell, C6, 0.430, 0.230),
        ]),
        Sound::Soft => play_phrase(&[
            (Pluck, E4, 0.000, 0.185),
            (Marimba, G4, 0.155, 0.210),
            (Pluck, C5, 0.330, 0.245),
        ]),
        Sound::DeepChime => play_wav(include_bytes!("../assets/sounds/reminder-deep-chime.wav")),
        Sound::LevelUp => play_wav(include_bytes!("../assets/sounds/reminder-level-up.wav")),
        Sound::Notification => play_wav(include_bytes!("../assets/sounds/reminder-notification.wav")),
        Sound::Glass => play_phrase(&[(Bell, C6, 0.000, 0.200), (Bell, G5, 0.105, 0.260)]),
        Sound::Echo => play_phrase(&[
            (Pluck, C5, 0.000, 0.190),
            (Pluck, C5, 0.170, 0.145),
            (Pluck, C5, 0.320, 0.090),
        ]),
        Sound::WarmBell => play_phrase(&[
            (Bell, G4, 0.000, 0.480),
            (Marimba, E4, 0.070, 0.300),
        ]),
        Sound::BrightPing => play_phrase(&[(Bell, C6, 0.000, 0.240)]),
        Sound::GentleRise => play_phrase(&[
            (Marimba, E4, 0.000, 0.190),
            (Pluck, C5, 0.135, 0.215),
            (Marimba, E5, 0.280, 0.280),
        ]),
        Sound::Silent => Ok(()),
    }
}

#[cfg(windows)]
fn edge_wave(effect: EdgeSound) -> &'static [u8] {
    match effect {
        EdgeSound::Expand => include_bytes!("../assets/sounds/edge-open.wav"),
        EdgeSound::Retract => include_bytes!("../assets/sounds/edge-close.wav"),
        EdgeSound::Tab | EdgeSound::Press => {
            include_bytes!("../assets/sounds/button-click.wav")
        }
        EdgeSound::Select => include_bytes!("../assets/sounds/control-click.wav"),
        EdgeSound::Tick => include_bytes!("../assets/sounds/slider-tick.wav"),
        EdgeSound::Slide => include_bytes!("../assets/sounds/slider-loop.wav"),
        EdgeSound::Enable => include_bytes!("../assets/sounds/switch-on.wav"),
        EdgeSound::Disable => include_bytes!("../assets/sounds/switch-off.wav"),
    }
}

#[cfg(windows)]
const E4: f32 = 329.63;
#[cfg(windows)]
const G4: f32 = 392.00;
#[cfg(windows)]
const C5: f32 = 523.25;
#[cfg(windows)]
const E5: f32 = 659.25;
#[cfg(windows)]
const G5: f32 = 783.99;
#[cfg(windows)]
const C6: f32 = 1046.50;

#[cfg(windows)]
#[derive(Clone, Copy)]
enum Voice {
    Marimba,
    Bell,
    Pluck,
}

#[cfg(windows)]
fn play_phrase(notes: &[(Voice, f32, f32, f32)]) -> Result<(), String> {
    use std::f32::consts::TAU;

    let duration = notes
        .iter()
        .map(|&(_, _, start, length)| start + length)
        .fold(0.0, f32::max);
    play_wave(duration, |time| {
        0.18 * notes
            .iter()
            .map(|&(voice, frequency, start, length)| {
                let age = time - start;
                if !(0.0..length).contains(&age) {
                    return 0.0;
                }
                let phase = TAU * frequency * age;
                let attack = (age / 0.004).min(1.0);
                let decay = (1.0 - age / length).powi(2);
                let overtones = (-age * 38.0).exp();
                let tone = match voice {
                    Voice::Marimba => 0.86 * phase.sin() + overtones * 0.14 * (4.0 * phase).sin(),
                    Voice::Bell => {
                        0.79 * phase.sin()
                            + overtones * (0.15 * (2.0 * phase).sin() + 0.06 * (5.0 * phase).sin())
                    }
                    Voice::Pluck => {
                        0.81 * phase.sin()
                            + overtones * (0.15 * (2.0 * phase).sin() + 0.04 * (3.0 * phase).sin())
                    }
                };
                attack * decay * tone
            })
            .sum::<f32>()
    })
}

#[cfg(windows)]
fn play_wave(duration: f32, sample: impl Fn(f32) -> f32) -> Result<(), String> {
    const RATE: u32 = 22050;
    let samples = (RATE as f32 * duration).ceil() as u32;
    let mut wave = Vec::with_capacity((44 + samples * 2) as usize);
    wave.extend(b"RIFF");
    wave.extend((36 + samples * 2).to_le_bytes());
    wave.extend(b"WAVEfmt ");
    wave.extend(16u32.to_le_bytes());
    wave.extend(1u16.to_le_bytes());
    wave.extend(1u16.to_le_bytes());
    wave.extend(RATE.to_le_bytes());
    wave.extend((RATE * 2).to_le_bytes());
    wave.extend(2u16.to_le_bytes());
    wave.extend(16u16.to_le_bytes());
    wave.extend(b"data");
    wave.extend((samples * 2).to_le_bytes());
    for index in 0..samples {
        let value = sample(index as f32 / RATE as f32).clamp(-1.0, 1.0);
        wave.extend(((value * i16::MAX as f32) as i16).to_le_bytes());
    }
    play_wav(&wave)
}

#[cfg(windows)]
fn play_wav(wave: &[u8]) -> Result<(), String> {
    use std::ptr::null_mut;
    use windows_sys::Win32::Media::Audio::{PlaySoundW, SND_MEMORY, SND_NODEFAULT};

    // Play synchronously on the blocking worker so the WAV stays alive during playback.
    let played =
        unsafe { PlaySoundW(wave.as_ptr().cast(), null_mut(), SND_MEMORY | SND_NODEFAULT) };
    (played != 0)
        .then_some(())
        .ok_or_else(|| "Could not play sound".into())
}

#[cfg(not(windows))]
fn play(_sound: Sound) -> Result<(), String> {
    Ok(())
}

#[cfg(not(windows))]
fn update_edge_playback(_effect: Option<EdgeSound>, _sequence: u64) -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::play_in_order;
    use std::{
        sync::{
            Arc,
            atomic::{AtomicUsize, Ordering},
        },
        time::Duration,
    };

    #[test]
    fn concurrent_reminder_requests_play_without_overlap() {
        tauri::async_runtime::block_on(async {
            let active = Arc::new(AtomicUsize::new(0));
            let completed = Arc::new(AtomicUsize::new(0));
            let requests: Vec<_> = (0..8)
                .map(|_| {
                    let active = active.clone();
                    let completed = completed.clone();
                    tauri::async_runtime::spawn(play_in_order(move || {
                        assert_eq!(active.fetch_add(1, Ordering::SeqCst), 0);
                        std::thread::sleep(Duration::from_millis(5));
                        completed.fetch_add(1, Ordering::SeqCst);
                        active.fetch_sub(1, Ordering::SeqCst);
                        Ok(())
                    }))
                })
                .collect();
            for request in requests {
                request.await.unwrap().unwrap();
            }
            assert_eq!(completed.load(Ordering::SeqCst), 8);
        });
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "plays audio on the default Windows output device"]
    fn windows_plays_edge_effects_without_queueing_and_protects_reminders() {
        use super::{EDGE_PLAYBACK, EdgeSound, PLAYBACK, Sound, edge_sound, preview_sound};

        tauri::async_runtime::block_on(async {
            let effects = [
                EdgeSound::Expand,
                EdgeSound::Tab,
                EdgeSound::Tick,
                EdgeSound::Press,
                EdgeSound::Select,
                EdgeSound::Enable,
                EdgeSound::Disable,
                EdgeSound::Retract,
            ];
            for (index, effect) in effects.into_iter().enumerate() {
                edge_sound(Some(effect), index as u64 + 1).unwrap();
            }
            let sequence = effects.len() as u64;
            edge_sound(Some(EdgeSound::Tick), sequence + 1).unwrap();
            edge_sound(None, sequence + 3).unwrap();
            edge_sound(Some(EdgeSound::Tick), sequence + 2).unwrap();
            assert!(EDGE_PLAYBACK.lock().unwrap().active.is_none());

            edge_sound(Some(EdgeSound::Select), sequence + 4).unwrap();
            edge_sound(None, sequence + 5).unwrap();
            assert!(EDGE_PLAYBACK.lock().unwrap().active == Some(EdgeSound::Select));
            {
                let _reminder = PLAYBACK.lock().await;
                edge_sound(Some(EdgeSound::Tick), sequence + 6).unwrap();
                assert!(EDGE_PLAYBACK.lock().unwrap().active.is_none());
            }
            preview_sound(Sound::Soft).await.unwrap();
            preview_sound(Sound::Chime).await.unwrap();
        });
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "plays repeated slider audio on the default Windows output device"]
    fn windows_slider_loop_stops_on_release_and_idle() {
        use super::{EDGE_PLAYBACK, EdgeSound, edge_sound};

        tauri::async_runtime::block_on(async {
            for sequence in 1..=20 {
                edge_sound(Some(EdgeSound::Slide), sequence).unwrap();
                assert_eq!(
                    EDGE_PLAYBACK
                        .lock()
                        .unwrap()
                        .slide
                        .as_ref()
                        .unwrap()
                        .started_at,
                    1
                );
                tokio::time::sleep(Duration::from_millis(28)).await;
            }

            edge_sound(None, 21).unwrap();
            assert!(EDGE_PLAYBACK.lock().unwrap().slide.is_none());
            tokio::time::sleep(Duration::from_millis(180)).await;

            for sequence in 22..=33 {
                edge_sound(Some(EdgeSound::Slide), sequence).unwrap();
                tokio::time::sleep(Duration::from_millis(28)).await;
            }
            tokio::time::sleep(Duration::from_millis(180)).await;
            assert!(EDGE_PLAYBACK.lock().unwrap().active.is_none());
        });
    }
}
