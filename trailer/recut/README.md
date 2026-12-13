# The Matrix Online browser playtest

The final local render is `MxO-Join-the-Browser-Playtest.mp4`. It includes the [video description and project credits](description.txt). The earlier local cut is `MxO-Jack-In.mp4`. The source repository excludes the rendered movies and the working footage.

## Shot notes

| Seconds | Picture |
| --- | --- |
| 0–8 | One moving shot of the Slums, followed by a signal cut and telephone ring. The history refers to the original game. The footage comes from the revival. |
| 8–13 | Kestrel steps out of the lineup and into the city. The browser surround is a graphic from the earlier edit. |
| 13–16.5 | Tyndall offers Welcome to the Matrix. The mission confirmation and objective panels were enlarged from two captures over a moving view of Kestrel. |
| 16.5–20 | Jump and run. The enlarged FPS line comes from each corresponding frame of the second take. It measures the client during that recording. The trailer plays at 30 fps. |
| 20–25 | “Jack in from your browser.” over the bridge flyover, followed by the touch UI captured in Chrome mobile emulation and framed in the earlier phone graphic. |
| 25–32 | Staged in the local mxo-web world viewer with the client’s character renderer and paired Interlock tracks. The camera moves around the fighters and the action slows at the apex. |
| 32–40 | Aerial views from the same local viewer. The end card uses a custom animated type treatment. |

The stereo score, telephone, clicks, ambience and impacts are synthesized in score.py. No external music or sound packs are needed.

## Local rebuild

Keep this folder together, including the ignored work folder. It contains the selected playtest frames in work/rushes and the new camera takes in their own directories. No game install or running server is needed to re-edit the selection. The MP4 is self-contained.

Use Windows with Python 3.12, FFmpeg on PATH and the fonts Georgia, Felix Titling, Cascadia Mono and MS Gothic. From this folder, run the following commands to overwrite the local render.

```powershell
python -m pip install -r requirements.txt
python edit.py
python score.py
python finish.py
```

For a sound-only revision, run score.py and finish.py while work/picture.mp4 is present. For quick picture checks, use `python edit.py check`. Timing in edit.py is in 30 fps frames. Timing in score.py is in seconds except for the impact list.
