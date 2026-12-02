import asyncio
import os
import subprocess
import edge_tts

OUT_DIR = "/home/antigravity/beef-wire/public/audio/breaks"
TMP_DIR = "/tmp/beefwire_breaks"
os.makedirs(OUT_DIR, exist_ok=True)
os.makedirs(TMP_DIR, exist_ok=True)

# 5 realistic FM DJ song-to-song transition drops (back-selling previous song + teasing next song)
BREAKS = [
    (
        "break_kendrick_to_durk.mp3",
        "en-US-AndrewMultilingualNeural", "+6%", "+0Hz",
        "That was Kendrick Lamar with Not Like Us — still the biggest anthem out of Compton! Stay locked to Beef Wire 24/7. Coming up next, we're taking it straight to Chicago — Lil Durk and J. Cole with All My Life!"
    ),
    (
        "break_future_to_50.mp3",
        "en-US-AvaMultilingualNeural", "+7%", "+2Hz",
        "Yo, you just heard Future, Metro Boomin, and Kendrick with Like That — the verse that started it all! Don't touch that dial, we're taking it back to Queens next with 50 Cent, Many Men, right here on Beef Wire FM!"
    ),
    (
        "break_pop_to_cench.mp3",
        "en-US-AndrewMultilingualNeural", "+6%", "+0Hz",
        "That was the late great Pop Smoke with Dior — Brooklyn drill royalty! Taking it across the pond to London next, Central Cee with Doja. Keep it locked for more hip-hop heat and live court updates!"
    ),
    (
        "break_travis_to_keef.mp3",
        "en-US-AvaMultilingualNeural", "+7%", "+2Hz",
        "Whew! Travis Scott and Playboi Carti just tore the roof off with FE!N! Coming up next, we're paying homage to the Chicago drill blueprint — Chief Keef with Love Sosa, only on Beef Wire 24/7!"
    ),
    (
        "break_drake_to_glo.mp3",
        "en-US-BrianMultilingualNeural", "+7%", "-3Hz",
        "That was Drake with Family Matters, live on Beef Wire 24/7 FM! Remember to check the Video Wall for new drops from VladTV, Trap More Ross, and Say Cheese. Up next out of Memphis — GloRilla with Yeah Glo!"
    )
]

async def main():
    for filename, voice, rate, pitch, text in BREAKS:
        raw_mp3 = os.path.join(TMP_DIR, filename)
        final_mp3 = os.path.join(OUT_DIR, filename)
        for attempt in range(4):
            try:
                comm = edge_tts.Communicate(text=text, voice=voice, rate=rate, pitch=pitch)
                await comm.save(raw_mp3)
                if os.path.exists(raw_mp3) and os.path.getsize(raw_mp3) > 5000:
                    break
            except Exception as e:
                print(f"Retry {attempt+1} for {filename}: {e}")
                await asyncio.sleep(1.5 * (attempt + 1))
        # Apply warm FM radio broadcast EQ + compression + loudness normalization
        subprocess.run([
            "ffmpeg", "-y", "-i", raw_mp3,
            "-af", "highpass=f=85,equalizer=f=3200:t=q:w=1.2:g=2.5,acompressor=threshold=-18dB:ratio=3:attack=5:release=60,loudnorm=I=-14:TP=-1.5:LRA=9",
            "-c:a", "libmp3lame", "-b:a", "160k",
            final_mp3
        ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
        print(f"Created {final_mp3} ({os.path.getsize(final_mp3)//1024} KB)")
        await asyncio.sleep(0.7)

if __name__ == "__main__":
    asyncio.run(main())
