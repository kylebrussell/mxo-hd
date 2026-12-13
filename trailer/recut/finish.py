from pathlib import Path
import subprocess,os
os.chdir(Path(__file__).resolve().parent)
description = Path('description.txt').read_text(encoding='utf-8').strip()
subprocess.run([
    'ffmpeg', '-y', '-loglevel', 'error',
    '-i', 'work/picture.mp4', '-i', 'work/score.wav',
    '-c:v', 'copy', '-bsf:v', 'h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1',
    '-c:a', 'aac', '-b:a', '256k', '-af', 'volume=-0.8dB', '-movflags', '+faststart',
    '-metadata', 'title=The Matrix Online | Browser Playtest',
    '-metadata', 'description=' + description,
    '-metadata', 'comment=Browser playtest footage and in-engine cinematics.',
    'MxO-Join-the-Browser-Playtest.mp4',
], check=True)
