#!/usr/bin/env bash
# Build the optional web intro from an installed client's five startup reels.
set -euo pipefail
if (( $# != 2 )); then
  echo "Usage: $0 Bink-directory output.mp4" >&2
  exit 2
fi
source_dir=$1
output=$2
staging=$(mktemp "${output}.XXXXXX")
trap 'rm -f -- "$staging"' EXIT
ffmpeg -nostdin -loglevel error -y \
  -i "$source_dir/wbie.bik" -i "$source_dir/sega.bik" -i "$source_dir/Bumper_800_600.bik" \
  -i "$source_dir/SOESplash.bik" -i "$source_dir/ATI.bik" \
  -filter_complex_threads 1 -filter_complex '
    [0:v]fps=30,setsar=1[v0]; [0:a]aresample=48000[a0];
    [1:v]fps=30,setsar=1[v1]; anullsrc=r=48000:cl=stereo:d=3[a1];
    [2:v]fps=30,setsar=1[v2]; [2:a]aresample=48000[a2];
    [3:v]fps=30,setsar=1[v3]; [3:a]aresample=48000[a3];
    [4:v]fps=30,setsar=1[v4]; [4:a]aresample=48000[a4];
    [v0][a0][v1][a1][v2][a2][v3][a3][v4][a4]concat=n=5:v=1:a=1[v][a]' \
  -map '[v]' -map '[a]' -c:v libx264 -threads 2 -crf 22 -pix_fmt yuv420p \
  -c:a aac -b:a 128k -movflags +faststart -f mp4 "$staging"
chmod 644 "$staging"
mv -f -- "$staging" "$output"
