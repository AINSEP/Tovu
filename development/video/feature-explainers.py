"""Render silent feature animatics, caption files, and a 30-second overview."""

import argparse
from functools import lru_cache
import math
from pathlib import Path
import subprocess
import textwrap

from PIL import Image, ImageDraw, ImageFont

SIZE = (960, 540)
FPS = 24
BEAT_SECONDS = 10
CLIPS = (
    ("site-chat", "Site chat", "#83E4E6", (
        ("Give visitors\na place to ask.", "Open the chat panel on the site.",
         "A visitor can ask a question without leaving the page.", "Chat panel", "Ask a question", "Open"),
        ("Stay with\nthe question.", "Show the answer next to the page.",
         "Read the reply while keeping the original page in view.", "Conversation", "Reply appears", "Read"),
        ("Continue\nthe conversation.", "Ask a follow-up in the same thread.",
         "Use a follow-up to clarify an answer or ask for the next step.", "Conversation", "Follow-up question", "Send"),
    )),
    ("pages", "Pages", "#D1BAFF", (
        ("Start with\na page.", "Open Pages and create a draft.",
         "Start with a title and a draft that you can edit.", "Pages", "Create a page", "Draft"),
        ("Edit in\ncontext.", "Add content and preview the page.",
         "Review the layout and content before visitors can see it.", "Page editor", "Check the layout", "Preview"),
        ("Publish\nwhen ready.", "Review the draft, then publish.",
         "Publish the finished page when it is ready for visitors.", "Page editor", "Review changes", "Publish"),
    )),
    ("plugins", "Plugins", "#FFCD81", (
        ("Find the right\ncapability.", "Open the plugin list.",
         "Browse the capabilities available to your project.", "Plugins", "Browse capabilities", "Explore"),
        ("Connect\nwhat you need.", "Open the plugin's setup controls.",
         "Complete the connection steps for the selected plugin.", "Plugin details", "Connection setup", "Connect"),
        ("Try it on\na real task.", "Use the connected capability.",
         "Check the tool on a small task before relying on it.", "Assistant", "Try a sample task", "Run"),
    )),
    ("sign-in", "Sign-in", "#ADDA97", (
        ("Open your\nworkspace.", "Start from your project's sign-in page.",
         "Open the workspace you intend to work in.", "Workspace", "Open sign-in", "Continue"),
        ("Sign in\nsecurely.", "Use your configured sign-in method.",
         "Complete sign-in in the browser with your own account.", "Sign-in", "Complete sign-in", "Verify"),
        ("Return to\nyour work.", "Check the workspace after sign-in.",
         "Confirm you are in the correct project before making changes.", "Workspace", "Confirm project", "Open"),
    )),
    ("deploy", "Deploy", "#FFAAAD", (
        ("Choose where\nto publish.", "Open the publishing controls.",
         "Select the destination for your site.", "Publishing", "Select destination", "Choose"),
        ("Review the\nrelease.", "Check the selected target and changes.",
         "Review what will be sent before confirming the deployment.", "Deployment", "Review destination", "Confirm"),
        ("Check the\nlive site.", "Open the result after deployment.",
         "Verify the live page and try its main visitor flow.", "Deployment status", "Verify what shipped", "View"),
    )),
)


@lru_cache
def font(size, *, bold=False):
    name = "DejaVuSans-Bold.ttf" if bold else "DejaVuSans.ttf"
    return ImageFont.truetype(name, size)


@lru_cache
def background():
    image = Image.new("RGB", SIZE)
    draw = ImageDraw.Draw(image)
    for y in range(SIZE[1]):
        shade = y / SIZE[1]
        draw.line((0, y, SIZE[0], y), fill=(int(16 + 13 * shade), int(23 + 5 * shade), 41))
    return image


def rounded(draw, box, *, fill, radius=12, outline=None):
    draw.rounded_rectangle(box, radius=radius, fill=fill, outline=outline, width=2)


def draw_workflow(draw, beat, color, stage, elapsed):
    _, _, _, panel, action, button = beat
    y = 110 + round(24 * math.exp(-6 * elapsed))
    rounded(draw, (514, y + 12, 900, y + 266), fill="#09111F", radius=23)
    rounded(draw, (514, y, 900, y + 254), fill="#1D2940", radius=23, outline="#384961")
    for index, dot in enumerate(("#FFAAAD", "#FFCD81", "#ADDA97")):
        x = 541 + index * 14
        draw.ellipse((x, y + 23, x + 7, y + 30), fill=dot)
    draw.line((534, y + 50, 880, y + 50), fill="#384961")
    draw.text((540, y + 69), panel, font=font(19, bold=True), fill="#D8E3F6")
    rounded(draw, (538, y + 109, 875, y + 171), fill="#101B2C")
    draw.text((554, y + 129), action, font=font(19), fill="#FFFFFF")
    rounded(draw, (538, y + 188, 672, y + 230), fill=color)
    draw.text((605, y + 209), button, font=font(17, bold=True), fill="#111A27", anchor="mm")
    track_x = 709
    for index in range(3):
        x = track_x + index * 48
        fill = color if index <= stage else "#40516B"
        rounded(draw, (x, y + 208, x + 35, y + 212), fill=fill, radius=2)


def frame(clip, beat_index, elapsed, progress):
    _, name, color, beats = clip
    beat = beats[beat_index]
    heading, instruction, caption, *_ = beat
    image = background().copy()
    draw = ImageDraw.Draw(image)
    draw.line((60, 70, 900, 70), fill="#3F4C63")
    draw.text((60, 33), name.upper(), font=font(17, bold=True), fill=color)
    draw.multiline_text((58, 128), heading, font=font(49, bold=True), fill="#F5F7FD", spacing=2)
    draw.multiline_text((61, 280), textwrap.fill(instruction, 33), font=font(22), fill="#C1CDE0", spacing=7)
    draw_workflow(draw, beat, color, beat_index, elapsed)
    rounded(draw, (60, 413, 900, 479), fill="#10192A")
    draw.text((480, 446), caption, font=font(20), fill="#EEF4FF", anchor="mm")
    rounded(draw, (60, 504, 900, 508), fill="#3F4C63", radius=2)
    rounded(draw, (60, 504, 61 + round(progress * 839), 508), fill=color, radius=2)
    return image


def timestamp(seconds):
    minutes, seconds = divmod(seconds, 60)
    return f"00:{minutes:02d}:{seconds:02d},000"


def render(output, name, scenes, seconds_per_scene):
    video = output / f"{name}.mp4"
    captions = output / f"{name}.srt"
    command = [
        "ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24",
        "-s", f"{SIZE[0]}x{SIZE[1]}", "-r", str(FPS), "-i", "pipe:0", "-an",
        "-threads", "2", "-c:v", "libx264", "-preset", "fast", "-crf", "22",
        "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(video),
    ]
    with subprocess.Popen(command, stdin=subprocess.PIPE) as encoder:
        for scene_index, (clip, beat_index) in enumerate(scenes):
            for number in range(seconds_per_scene * FPS):
                elapsed = number / FPS
                progress = (scene_index + elapsed / seconds_per_scene) / len(scenes)
                encoder.stdin.write(frame(clip, beat_index, elapsed, progress).tobytes())
        encoder.stdin.close()
        if encoder.wait():
            raise RuntimeError(f"Encoding failed for {name}")
    captions.write_text(
        "\n\n".join(
            f"{index + 1}\n{timestamp(index * seconds_per_scene)} --> {timestamp((index + 1) * seconds_per_scene)}\n"
            f"{clip[3][beat_index][2]}"
            for index, (clip, beat_index) in enumerate(scenes)
        ) + "\n", encoding="utf-8",
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    render(args.output, "overview", [(clip, 0) for clip in CLIPS], 6)
    for clip in CLIPS:
        render(args.output, clip[0], [(clip, index) for index in range(len(clip[3]))], BEAT_SECONDS)


if __name__ == "__main__":
    main()
