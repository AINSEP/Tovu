# Feature video drafts

The 30-second overview brings together the first shot from the five feature clips. The individual clips have three ten-second beats each. The graphics represent workflow steps. Use recordings of the actual controls for a finished demonstration. Exported captions double as the voice-over draft.

Install Pillow, FFmpeg with libx264, and DejaVu Sans on the rendering machine. Run `python3 development/video/feature-explainers.py <output-directory>` in Cloud to produce six captioned MP4s and their matching SRT files.

For a finished cut, record the hands-on flows against disposable projects with sample content. Keep account details and keys outside the recording. Start on the first meaningful action, remove waits and repeated clicks, and hold each result long enough to read. Capture a real sign-in and deployment on approved accounts, and verify the destination before using the recording.

Record dry narration and keep music on a separate track. Use the same speech and music measurement window for `ebur128=peak=true` before mixing. Aim for music 12–16 LU below the voice during speech and a final master near −16 LUFS integrated and at or below −1 dBTP. Listen across transitions, check the captions against the narration, and review exported cuts in Chrome before approval.
