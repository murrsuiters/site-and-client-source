#!/usr/bin/env python3
"""Songs for the coming soon screen: turns a folder of mp3s into
website/public/coming-soon/songs/ with, per song, the audio and the time of each word
sung (what the screen shows at the bottom), plus the index songs.json.

    pip install faster-whisper numpy
    python3 website/tools/lyrics/make-songs.py <folder with the .mp3 files> [--model small] [--raw <cache folder>] [--lyrics <folder>]

Whisper (speech to text, run here on the CPU) finds the words and when each
starts and ends. The first run of a song takes a few minutes; its raw result
is kept in the cache folder (default: website/tools/lyrics/.raw, not committed), so
running again only redoes what changed. Words it was unsure of are dropped
and what is kept can be wrong: fix a song by editing its .json (a list of
{ "w": word, "s": start seconds, "e": end seconds }).
Title and artist come from the mp3's tags, else the file name.

--lyrics <folder>: a .txt of the song's lyrics per song (matched by name, e.g.
freudian.txt; [Verse] lines are ignored). The words shown are then the text's
own, spelled as written; Whisper's words only say when each is sung: words
both have in common take its times, the rest are spread between the nearest
ones. Prints how much of each text was found in the audio.
"""
import difflib, json, os, re, shutil, subprocess, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]  # website/
OUT = ROOT / "public" / "coming-soon" / "songs"
MIN_PROBABILITY = 0.12  # drop words the model gave less than this


def arg(name, default):
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else default


def tags(path):
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format_tags=title,artist", "-of", "json", str(path)],
                         capture_output=True, text=True).stdout
    t = (json.loads(out or "{}").get("format") or {}).get("tags") or {}
    t = {k.lower(): v for k, v in t.items()}
    return t.get("title"), re.sub(r"\s*-\s*Topic$", "", t.get("artist") or "") or None


def slug(text):
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")


def raw_words(path, cache, model_name):
    cached = cache / f"{path.stem}.json"
    if cached.exists():
        return json.loads(cached.read_text())
    import numpy as np
    from faster_whisper import WhisperModel
    model = WhisperModel(model_name, device="cpu", compute_type="int8")
    audio = np.frombuffer(subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-f", "f32le", "-ac", "1", "-ar", "16000", "-"],
                                         capture_output=True, check=True).stdout, dtype=np.float32)
    segments, _ = model.transcribe(audio, word_timestamps=True, language="en", condition_on_previous_text=False, beam_size=5)
    words = [{"w": w.word.strip(), "s": round(w.start, 2), "e": round(w.end, 2), "p": round(w.probability, 2)} for seg in segments for w in seg.words]
    cache.mkdir(parents=True, exist_ok=True)
    cached.write_text(json.dumps(words))
    return words


def clean(words):
    out = []
    for w in words:
        text = re.sub(r"^[\"“(\[]+|[.,!?;:\"”)\]…]+$", "", w["w"]).strip()
        if not text or w.get("p", 1) < MIN_PROBABILITY or w["e"] <= w["s"]:
            continue
        # The model repeats itself over instrumentals: more than 3 of the same word in a row is dropped.
        if len(out) >= 3 and all(o["w"].lower() == text.lower() for o in out[-3:]):
            continue
        out.append({"w": text, "s": w["s"], "e": w["e"]})
    return out


def lyric_tokens(text):
    """The words of a lyrics text, as shown: no [Section] lines, no brackets, dashes or end punctuation.
    -> [(word, line number)]: the screen shows one line at a time."""
    words = []
    number = -1
    for line in text.splitlines():
        if re.fullmatch(r"\s*\[[^\]]*\]\s*", line):
            continue
        number += 1
        line = re.sub(r"[()\[\]\u2014\u2013\"\u201c\u201d\u2026]", " ", line)
        for raw in line.split():
            w = re.sub(r"^[^\w']+|[^\w']+$", "", raw)
            w = re.sub(r"^'+(?=\W|$)|(?<=\W)'+$", "", w) if w.strip("'") == "" else w
            if re.search(r"\w", w):
                words.append((w, number))
    return words


norm = lambda w: re.sub(r"[^a-z0-9]", "", w.lower())


def align(lyrics, heard):
    """lyrics: [(word as written, line number)]; heard: [{w, s, e}] from Whisper. -> [{w, s, e, l}] for every lyric word."""
    lines = [l for _, l in lyrics]
    lyrics = [w for w, _ in lyrics]
    a, b = [norm(w) for w in lyrics], [norm(h["w"]) for h in heard]
    blocks = difflib.SequenceMatcher(None, a, b, autojunk=False).get_matching_blocks()
    out = [None] * len(lyrics)
    matched = 0
    for i, j, n in blocks:
        for k in range(n):
            out[i + k] = {"w": lyrics[i + k], "s": heard[j + k]["s"], "e": heard[j + k]["e"]}
            matched += 1
    # The stretches between matches: the time the audio words there span, else the gap between the neighbours.
    prev_i, prev_j = -1, -1
    for i, j, n in blocks + [(len(lyrics), len(heard), 0)]:
        gap = list(range(prev_i + 1, i))
        if gap:
            heard_gap = heard[prev_j + 1:j]
            lo = heard_gap[0]["s"] if heard_gap else (out[prev_i]["e"] if prev_i >= 0 else 0.0)
            hi = heard_gap[-1]["e"] if heard_gap else (out[i]["s"] if i < len(lyrics) else lo + 0.4 * len(gap))
            hi = max(hi, lo + 0.12 * len(gap))
            hi = min(hi, lo + 0.6 * len(gap))  # a sung word is not held for seconds: a pace, not the whole stretch
            weights = [len(norm(lyrics[k])) + 1 for k in gap]
            at = lo
            for k, wt in zip(gap, weights):
                span = (hi - lo) * wt / sum(weights)
                out[k] = {"w": lyrics[k], "s": round(at, 2), "e": round(at + span, 2)}
                at += span
        prev_i, prev_j = i + n - 1, j + n - 1
    # In order, never overlapping; each word knows its line.
    last = 0.0
    for o, line in zip(out, lines):
        o["l"] = line
        o["s"] = round(max(o["s"], last), 2)
        o["e"] = round(max(o["e"], o["s"] + 0.08), 2)
        last = o["s"]
    return out, matched / max(1, len(lyrics))


def anchor(words, spans):
    """spans: { line number: [start, end] }: spreads each listed line's words over its span (by length), then keeps the order."""
    for key, (start, end) in spans.items():
        mine = [w for w in words if w.get("l") == int(key)]
        if not mine:
            continue
        weights = [len(norm(w["w"])) + 1 for w in mine]
        at = start
        for w, wt in zip(mine, weights):
            span = (end - start) * wt / sum(weights)
            w["s"], w["e"] = round(at, 2), round(at + span, 2)
            at += span
    # A line that moved can overlap its neighbours: later words never start before an earlier one.
    last = 0.0
    for w in words:
        w["s"] = round(max(w["s"], last), 2)
        w["e"] = round(max(w["e"], w["s"] + 0.05), 2)
        last = w["s"]
    return words


def lyrics_for(folder, sid):
    """The .txt in folder whose name best matches the song's id."""
    best, score = None, 0.0
    for f in folder.glob("*.txt"):
        r = difflib.SequenceMatcher(None, slug(f.stem).replace("-", ""), sid.replace("-", "")).ratio()
        if r > score:
            best, score = f, r
    return best if score >= 0.7 else None


def main():
    folder = Path(sys.argv[1]).expanduser() if len(sys.argv) > 1 and not sys.argv[1].startswith("--") else None
    if not folder or not folder.is_dir():
        sys.exit(__doc__)
    cache = Path(arg("--raw", ROOT / "tools" / "lyrics" / ".raw"))
    OUT.mkdir(parents=True, exist_ok=True)
    index = []
    for mp3 in sorted(folder.glob("*.mp3")):
        title, artist = tags(mp3)
        title = title or mp3.stem.replace("-", " ").replace("_", " ").title()
        sid = slug(mp3.stem) if not title else slug(title)
        words = clean(raw_words(mp3, cache, arg("--model", "small")))
        if "--lyrics" in sys.argv:
            text = lyrics_for(Path(arg("--lyrics", ".")).expanduser(), sid)
            if text:
                words, found = align(lyric_tokens(text.read_text(encoding="utf-8")), words)
                print(f"{sid}: lyrics from {text.name}, {found:.0%} of its words found in the audio")
            else:
                print(f"{sid}: no lyrics file matched; keeping what Whisper heard")
        spans = json.loads((ROOT / "tools" / "lyrics" / "anchors.json").read_text()).get(sid)
        if spans:
            words = anchor(words, spans)
            print(f"{sid}: {len(spans)} lines set by hand (website/tools/lyrics/anchors.json)")
        shutil.copyfile(mp3, OUT / f"{sid}.mp3")
        (OUT / f"{sid}.json").write_text(json.dumps(words, separators=(",", ":")))
        index.append({"id": sid, "title": title, **({"artist": artist} if artist else {}),
                      "audio": f"/coming-soon/songs/{sid}.mp3", "words": f"/coming-soon/songs/{sid}.json"})
        print(f"{sid}: {len(words)} words")
    (OUT.parent / "songs.json").write_text(json.dumps(index, indent=1))


main()
