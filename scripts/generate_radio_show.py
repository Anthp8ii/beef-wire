import asyncio
import os
import subprocess
import wave
import numpy as np
import edge_tts

SR = 44100
OUT_DIR = "/tmp/beefwire_radio"
FINAL_MP3 = "/home/antigravity/beef-wire/public/audio/briefing.mp3"
os.makedirs(OUT_DIR, exist_ok=True)
os.makedirs(os.path.dirname(FINAL_MP3), exist_ok=True)

# ==================== 1. TALK SHOW SCRIPT (MULTI-HOST) ====================
# Format: (voice, rate, pitch, pause_before_sec, text)
LINES = [
    ("en-US-BrianMultilingualNeural", "+8%", "-4Hz", 1.8,
     "Beef Wire Radio! Live from the wire — hip-hop exclusives, court dockets, and all the smoke."),
    ("en-US-AndrewMultilingualNeural", "+6%", "+0Hz", 0.35,
     "Yo, what's good everybody! You're locked into the Beef Wire sixty-second briefing, I'm Drex—"),
    ("en-US-AvaMultilingualNeural", "+7%", "+2Hz", 0.10,
     "And I'm Maya! Look, let's get straight to the front page because D.J. Vlad and Boosie Badazz are not letting up."),
    ("en-US-AndrewMultilingualNeural", "+6%", "+0Hz", 0.15,
     "Man, what started over a five-thousand-dollar interview raise has gone completely nuclear—Charleston White, snitching accusations, and now fallout from the Yella Beezy verdict."),
    ("en-US-AvaMultilingualNeural", "+6%", "+2Hz", 0.30,
     "Hold up—speaking of the Court Docket, huge breaking news out of L.A. today! After beating all charges in his murder-for-hire trial back in September, a federal judge just conditionally granted Lil Durk release on bond ahead of his 2027 racketeering trial."),
    ("en-US-AndrewMultilingualNeural", "+6%", "+0Hz", 0.15,
     "Wild day in hip-hop court. Down in Dallas, Yella Beezy is facing life without parole after the Mo3 conviction, and everybody's watching New York this Friday, December fourth, when Drake's U.M.G. appeal over Not Like Us hits federal appeals court."),
    ("en-US-AvaMultilingualNeural", "+7%", "+2Hz", 0.20,
     "New drops from VladTV, Trap More Ross, Ten-Ninety Jake, and Say Cheese are live on the Video Wall right now."),
    ("en-US-AndrewMultilingualNeural", "+7%", "+0Hz", 0.12,
     "Sign in, vote who won, and drop your take in the comments. You're tuned to Beef Wire Radio—we out!")
]


async def synth_voices():
    clip_paths = []
    for i, (voice, rate, pitch, pause_before, text) in enumerate(LINES):
        mp3_path = os.path.join(OUT_DIR, f"line_{i:02d}.mp3")
        if os.path.exists(mp3_path) and os.path.getsize(mp3_path) > 15000:
            print(f"    [cached] line_{i:02d}.mp3")
            clip_paths.append((mp3_path, pause_before))
            continue
        for attempt in range(4):
            try:
                comm = edge_tts.Communicate(text=text, voice=voice, rate=rate, pitch=pitch)
                await comm.save(mp3_path)
                if os.path.exists(mp3_path) and os.path.getsize(mp3_path) > 5000:
                    print(f"    [ok] line_{i:02d}.mp3 ({os.path.getsize(mp3_path)} bytes)")
                    break
            except Exception as e:
                print(f"    [retry {attempt+1}] line_{i:02d}: {e}")
                await asyncio.sleep(1.5 * (attempt + 1))
        else:
            raise RuntimeError(f"Failed to synthesize line_{i:02d}")
        await asyncio.sleep(0.8)
        clip_paths.append((mp3_path, pause_before))
    return clip_paths


def get_duration(path):
    res = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", path],
        capture_output=True, text=True, check=True
    )
    return float(res.stdout.strip())


def build_vocal_track(clip_paths):
    # Concatenate all voice clips with natural conversational gaps into a stereo WAV
    inputs = []
    filter_parts = []
    idx = 0
    for mp3_path, pause_before in clip_paths:
        # Silence before clip
        sil_path = os.path.join(OUT_DIR, f"sil_{idx:02d}.wav")
        subprocess.run([
            "ffmpeg", "-y", "-f", "lavfi", "-i", f"anullsrc=r={SR}:cl=stereo",
            "-t", f"{pause_before:.2f}", sil_path
        ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
        inputs.extend(["-i", sil_path])
        filter_parts.append(f"[{idx*2}:a]")

        wav_path = os.path.join(OUT_DIR, f"line_{idx:02d}.wav")
        # Broadcast vocal EQ + light compression per clip
        subprocess.run([
            "ffmpeg", "-y", "-i", mp3_path,
            "-af", "highpass=f=85,equalizer=f=3200:t=q:w=1.2:g=2.5,acompressor=threshold=-18dB:ratio=3:attack=5:release=60",
            "-ar", str(SR), "-ac", "2", wav_path
        ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
        inputs.extend(["-i", wav_path])
        filter_parts.append(f"[{idx*2+1}:a]")
        idx += 1

    # Add 4 seconds of trailing outro silence for beat ride-out
    outro_sil = os.path.join(OUT_DIR, "sil_outro.wav")
    subprocess.run([
        "ffmpeg", "-y", "-f", "lavfi", "-i", f"anullsrc=r={SR}:cl=stereo",
        "-t", "4.0", outro_sil
    ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
    inputs.extend(["-i", outro_sil])
    filter_parts.append(f"[{idx*2}:a]")

    vocal_wav = os.path.join(OUT_DIR, "vocals_full.wav")
    n_streams = len(filter_parts)
    filter_complex = "".join(filter_parts) + f"concat=n={n_streams}:v=0:a=1[vout]"
    subprocess.run(
        ["ffmpeg", "-y", *inputs, "-filter_complex", filter_complex, "-map", "[vout]", "-ar", str(SR), "-ac", "2", vocal_wav],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True
    )
    return vocal_wav, get_duration(vocal_wav)


# ==================== 2. MODERN HIP-HOP / DRILL BEAT SYNTHESIS ====================
def midi_to_hz(m):
    return 440.0 * (2.0 ** ((m - 69) / 12.0))


def synthesize_beat(total_sec):
    bpm = 94.0
    beat_sec = 60.0 / bpm
    step_sec = beat_sec / 4.0  # 16th note
    n_samples = int((total_sec + 1.0) * SR)
    L = np.zeros(n_samples, dtype=np.float64)
    R = np.zeros(n_samples, dtype=np.float64)
    rng = np.random.default_rng(42)

    def add_stereo(buf_l, buf_r, start_idx, sig_l, sig_r=None):
        if sig_r is None:
            sig_r = sig_l
        end = min(len(buf_l), start_idx + len(sig_l))
        if start_idx >= len(buf_l) or end <= start_idx:
            return
        ln = end - start_idx
        buf_l[start_idx:end] += sig_l[:ln]
        buf_r[start_idx:end] += sig_r[:ln]

    # --- Intro Radio Riser (0.0s to 1.8s) + Sub Boom ---
    riser_len = int(1.8 * SR)
    t_r = np.linspace(0, 1.8, riser_len, endpoint=False)
    sweep_freq = 140.0 * (2.0 ** (t_r * 2.2))
    phase = 2 * np.pi * np.cumsum(sweep_freq) / SR
    riser = (0.14 * np.sin(phase) + 0.08 * rng.normal(0, 1, riser_len)) * (t_r / 1.8) ** 2.2
    add_stereo(L, R, 0, riser * 0.9, riser * 1.0)

    # Impact boom at 1.8s
    boom_len = int(1.4 * SR)
    t_b = np.linspace(0, 1.4, boom_len, endpoint=False)
    boom_f = 110.0 * np.exp(-t_b * 7.0) + 38.0
    boom = np.tanh(2.2 * np.sin(2 * np.pi * np.cumsum(boom_f) / SR)) * np.exp(-t_b * 2.6) * 0.65
    add_stereo(L, R, int(1.8 * SR), boom)

    # --- Drum & Bass Generators ---
    def make_kick():
        dur = 0.28
        t = np.linspace(0, dur, int(dur * SR), endpoint=False)
        f = 155.0 * np.exp(-t * 36.0) + 46.0
        body = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 11.0)
        click = np.sin(2 * np.pi * 1600 * t) * np.exp(-t * 140.0) * 0.25
        return np.tanh((body + click) * 1.6) * 0.72

    def make_snare():
        dur = 0.20
        t = np.linspace(0, dur, int(dur * SR), endpoint=False)
        noise = rng.normal(0, 1, len(t))
        # High-mid snap via difference filter
        snap = np.diff(noise, prepend=0) * np.exp(-t * 22.0) * 0.55
        tone = np.sin(2 * np.pi * 195.0 * t) * np.exp(-t * 30.0) * 0.35
        return np.tanh((snap + tone) * 1.4) * 0.45

    def make_hat(dur=0.055, vol=0.14):
        t = np.linspace(0, dur, int(dur * SR), endpoint=False)
        n = rng.normal(0, 1, len(t))
        hp = np.diff(np.diff(n, prepend=0), prepend=0)
        return hp * np.exp(-t * (1.0 / (dur * 0.32))) * vol

    def make_808(midi_note, dur_sec, glide_from=None):
        n = int(dur_sec * SR)
        t = np.linspace(0, dur_sec, n, endpoint=False)
        f1 = midi_to_hz(midi_note)
        if glide_from is not None:
            f0 = midi_to_hz(glide_from)
            f = f0 + (f1 - f0) * np.minimum(1.0, t / 0.12)
        else:
            f = f1 + 45.0 * np.exp(-t * 45.0)
        ph = 2 * np.pi * np.cumsum(f) / SR
        sig = np.sin(ph) + 0.22 * np.sin(2 * ph)
        env = np.minimum(1.0, t / 0.008) * np.exp(-t * 1.9)
        return np.tanh(sig * 1.55) * env * 0.48

    def make_chord(notes, dur_sec):
        n = int(dur_sec * SR)
        t = np.linspace(0, dur_sec, n, endpoint=False)
        cl = np.zeros(n)
        cr = np.zeros(n)
        for j, m in enumerate(notes):
            f = midi_to_hz(m)
            # Warm Rhodes-style electric piano harmonics with slight stereo detune
            s_l = (np.sin(2 * np.pi * f * t) + 0.28 * np.sin(2 * np.pi * 2 * f * t) * np.exp(-t * 2.5) + 0.08 * np.sin(2 * np.pi * 3 * f * t) * np.exp(-t * 5.0))
            s_r = (np.sin(2 * np.pi * (f * 1.003) * t) + 0.28 * np.sin(2 * np.pi * 2 * (f * 1.003) * t) * np.exp(-t * 2.5) + 0.08 * np.sin(2 * np.pi * 3 * f * t) * np.exp(-t * 5.0))
            pan = 0.35 + 0.3 * (j % 2)
            cl += s_l * pan
            cr += s_r * (1.0 - pan)
        env = np.minimum(1.0, t / 0.03) * np.exp(-t * 0.75)
        return cl * env * 0.13, cr * env * 0.13

    def make_dark_piano_note(midi_note, dur_sec=0.55):
        n = int(dur_sec * SR)
        t = np.linspace(0, dur_sec, n, endpoint=False)
        f = midi_to_hz(midi_note)
        sig = np.sin(2 * np.pi * f * t) + 0.35 * np.sin(4 * np.pi * f * t) * np.exp(-t * 4.0) + 0.12 * np.sin(6 * np.pi * f * t) * np.exp(-t * 7.0)
        env = np.minimum(1.0, t / 0.005) * np.exp(-t * 4.5)
        return sig * env * 0.14

    kick = make_kick()
    snare = make_snare()
    hat_soft = make_hat(0.05, 0.09)
    hat_accent = make_hat(0.07, 0.15)
    hat_open = make_hat(0.22, 0.11)

    # Dark Hip-Hop Chord Progression in F Minor (Fm9 -> DbMaj7 -> Bbm7 -> C7)
    chords = [
        [53, 56, 60, 63, 67],  # Fm9
        [49, 53, 56, 60, 65],  # DbMaj7
        [46, 53, 56, 60, 61],  # Bbm7
        [48, 52, 55, 58, 63],  # C7#9
    ]
    bass_roots = [29, 25, 34, 36]  # F1, Db1, Bb1, C2

    # Start main beat groove right after intro riser at 1.8s
    beat_start = 1.8
    bar_sec = beat_sec * 4.0
    total_bars = int((total_sec - beat_start) / bar_sec) + 1
    switch_bar = max(4, total_bars // 2)  # Beat switch halfway for Court Watch!

    for bar in range(total_bars):
        bar_t = beat_start + bar * bar_sec
        ch_idx = bar % 4

        # Warm electric piano pad every bar
        cl, cr = make_chord(chords[ch_idx], bar_sec * 1.05)
        add_stereo(L, R, int(bar_t * SR), cl, cr)

        # Gliding 808 pattern (steps 0, 6, 10, 14)
        root = bass_roots[ch_idx]
        add_stereo(L, R, int((bar_t + 0 * step_sec) * SR), make_808(root, step_sec * 5.5))
        add_stereo(L, R, int((bar_t + 6 * step_sec) * SR), make_808(root + 7, step_sec * 3.5, glide_from=root))
        add_stereo(L, R, int((bar_t + 10 * step_sec) * SR), make_808(root, step_sec * 4.0))
        if bar % 2 == 1:
            add_stereo(L, R, int((bar_t + 14 * step_sec) * SR), make_808(root + 12, step_sec * 2.0, glide_from=root))

        # Trap Kick & Snare
        kick_steps = [0, 3, 6, 10] if bar < switch_bar else [0, 3, 6, 11, 14]
        for st in kick_steps:
            add_stereo(L, R, int((bar_t + st * step_sec) * SR), kick)
        for st in [4, 12]:
            add_stereo(L, R, int((bar_t + st * step_sec) * SR), snare)

        # Syncopated Trap Hi-Hats + 32nd Rolls
        for st in range(16):
            st_t = bar_t + st * step_sec
            if st in (7, 15):
                # 32nd-note triplet roll
                for sub in range(3):
                    add_stereo(L, R, int((st_t + sub * (step_sec / 3.0)) * SR), hat_soft * 0.85, hat_soft)
            elif st == 14 and bar % 2 == 0:
                add_stereo(L, R, int(st_t * SR), hat_open * 0.8, hat_open)
            else:
                h = hat_accent if st % 2 == 0 else hat_soft
                add_stereo(L, R, int(st_t * SR), h, h * 0.9)

        # Beat Switch at halfway point: haunting dark Chicago/Metro piano top notes!
        if bar >= switch_bar:
            motif = [(0, 77), (3, 75), (6, 72), (10, 77), (12, 80), (14, 79)]
            for st, note in motif:
                p = make_dark_piano_note(note, 0.5)
                add_stereo(L, R, int((bar_t + st * step_sec) * SR), p * 0.75, p * 1.0)

    # Smooth fade-out over the last 3.2 seconds
    fade_n = int(3.2 * SR)
    fade_start = max(0, int(total_sec * SR) - fade_n)
    fade_end = min(n_samples, int(total_sec * SR))
    if fade_end > fade_start:
        curve = np.linspace(1.0, 0.0, fade_end - fade_start)
        L[fade_start:fade_end] *= curve
        R[fade_start:fade_end] *= curve
        L[fade_end:] = 0.0
        R[fade_end:] = 0.0

    # Soft master limiter on beat
    L = np.tanh(L * 0.9)
    R = np.tanh(R * 0.9)

    beat_wav = os.path.join(OUT_DIR, "beat.wav")
    stereo = np.stack([L, R], axis=1)
    pcm = np.clip(stereo * 32767.0, -32768, 32767).astype(np.int16)
    with wave.open(beat_wav, "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(pcm.tobytes())
    return beat_wav


def mix_radio_master(beat_wav, vocal_wav, total_sec):
    # Professional radio sidechain ducking: beat rides full volume during intro/pauses/outro,
    # and smoothly ducks under Drex & Maya's voices, then masters to -14 LUFS stereo MP3!
    filter_complex = (
        "[0:a]volume=0.52[beat_in];"
        "[1:a]asplit=2[voc_mix][voc_sc];"
        "[beat_in][voc_sc]sidechaincompress=threshold=0.015:ratio=6:attack=25:release=320:makeup=1[beat_ducked];"
        "[beat_ducked][voc_mix]amix=inputs=2:duration=longest:dropout_transition=2:normalize=0,"
        "loudnorm=I=-14:TP=-1.5:LRA=9[master]"
    )
    subprocess.run([
        "ffmpeg", "-y",
        "-i", beat_wav,
        "-i", vocal_wav,
        "-filter_complex", filter_complex,
        "-map", "[master]",
        "-t", f"{total_sec:.2f}",
        "-c:a", "libmp3lame", "-b:a", "192k",
        FINAL_MP3
    ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)


async def main():
    print("1/3 Synthesizing neural AI talk-show co-hosts (Announcer + Drex + Maya)...")
    clips = await synth_voices()
    print(f"    Generated {len(clips)} voice segments.")

    print("2/3 Assembling broadcast vocal track...")
    vocal_wav, total_sec = build_vocal_track(clips)
    print(f"    Total show duration: {total_sec:.1f}s")

    print("3/3 Synthesizing modern 94 BPM trap/drill beat & mastering FM sidechain mix...")
    beat_wav = synthesize_beat(total_sec)
    mix_radio_master(beat_wav, vocal_wav, total_sec)
    size_kb = os.path.getsize(FINAL_MP3) / 1024
    print(f"DONE! Saved studio radio show to {FINAL_MP3} ({size_kb:.1f} KB, {total_sec:.1f}s)")


if __name__ == "__main__":
    asyncio.run(main())
