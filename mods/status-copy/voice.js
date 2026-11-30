// Local dictation: start and stop recording, then return the transcript.
// ffmpeg records locally; Silero detects speech before Whisper transcribes it.
// Copy of lib/voice.js (status-copy): edit lib/voice.js, then run scripts/sync-lib.
//
import { div } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { exec, notify } from "herdr";

const VOICE_MAX = 60; // seconds per recording
// Herdr started from the Dock has a short PATH: Homebrew's folders are added. large-v3-turbo first, else any model.
const VAD_MODEL = "ggml-silero-v6.2.0.bin";
const ENGINE = 'PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"; ' +
  `d="$HOME/.local/share/whisper-cpp"; v="$d/vad/${VAD_MODEL}"; ` +
  'w="$d/ggml-large-v3-turbo.bin"; [ -f "$w" ] || w=$(ls "$d"/ggml-*.bin 2>/dev/null | head -n 1); ';
// What voice input lacks, as words on stdout ("ffmpeg whisper model vad"); empty when it's ready.
const MISSING = ENGINE + 'miss=""; command -v ffmpeg >/dev/null || miss="$miss ffmpeg"; command -v whisper-cli >/dev/null || miss="$miss whisper"; ' +
  '[ -n "$w" ] || miss="$miss model"; [ -s "$v" ] || miss="$miss vad"; ';
// Checked in the same call as the recording (no extra exec per press): exit 4 with the missing words. $$ is ffmpeg's
// pid after exec, so "stop" is a SIGINT to it (ffmpeg then finishes the file and exits 255).
// Emit a peak for each 125 ms of captured PCM. A first peak, even -inf, confirms audio is flowing.
const METER_FILTER = "aresample=16000,aformat=channel_layouts=mono,asetnsamples=n=2000:p=0,astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=Peak_level,ametadata=mode=print:key=lavfi.astats.Overall.Peak_level:direct=1";
const RECORD = MISSING + '[ -z "$miss" ] || { echo $miss; exit 4; }; echo $$ > "$1"; ' +
  `exec ffmpeg -nostdin -hide_banner -loglevel error -y -f avfoundation -i :default -t ${VOICE_MAX} -af "${METER_FILTER}:file=$3" -ar 16000 -ac 1 "$2"`;
// Ukrainian prompt with English terms and spoken numbers. A prompt with digits made Whisper write digits itself,
// and it merged number parts: "двадцять чотириста дев'яносто три" → "2493", "ді ей 5 4 3 8 9" → "Ай, 54389". Measured
// on an M3 Pro: 1.3-1.6 s per phrase. Tried and dropped: Parakeet TDT v3 (Orca's default, 0.1 s, but no language
// hint, so it wrote Ukrainian speech in Russian, and no prompt).
// ponytail: one fixed prompt (Dokka's DA prefix and our terms); make it a setting if other words keep coming out wrong.
export const VOICE_PROMPT = "Знайди задачу ді ей тринадцять сорок вісім і пі ар у GitHub. Зроби commit, push і відкрий pull request. Перевір git status, worktree, Herdr, Claude і Codex. Двадцять тисяч чотириста дев'яносто три, п'ять чотири три вісім дев'ять.";
const TRANSCRIBE = ENGINE + '[ -n "$w" ] && [ -s "$v" ] && command -v whisper-cli >/dev/null || exit 4; exec whisper-cli --vad --vad-model "$v" -m "$w" -l uk -nt -np --prompt "$2" -f "$1"';
const VAD_URL = `https://huggingface.co/ggml-org/whisper-vad/resolve/main/${VAD_MODEL}`;
const MODEL_URL = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin";
// The steps that set voice input up, for the missing parts only: { id, title, text, cmd }.
const setupSteps = (miss) => [
  miss.has("whisper") || miss.has("ffmpeg") ? {
    id: "brew", title: `Install ${[miss.has("whisper") && "whisper-cpp", miss.has("ffmpeg") && "ffmpeg"].filter(Boolean).join(" and ")}`,
    text: "ffmpeg records the microphone; whisper-cpp provides whisper-cli, which turns speech into text. Install them with Homebrew. No `brew` command? Install Homebrew first from https://brew.sh",
    cmd: `brew install ${[miss.has("whisper") && "whisper-cpp", miss.has("ffmpeg") && "ffmpeg"].filter(Boolean).join(" ")}`,
  } : null,
  miss.has("model") ? {
    id: "model", title: "Download the Whisper model (1.6 GB)",
    text: "The speech-to-text model, large-v3-turbo. File: `~/.local/share/whisper-cpp/ggml-large-v3-turbo.bin`. Any other `ggml-*.bin` model in that folder also works.",
    cmd: `curl -L --create-dirs -o ~/.local/share/whisper-cpp/ggml-large-v3-turbo.bin ${MODEL_URL}`,
  } : null,
  miss.has("vad") ? {
    id: "vad", title: "Download the speech detection model (under 1 MB)",
    text: `Silero VAD: Whisper uses it to skip silence, so a recording without speech inserts nothing. File: \`~/.local/share/whisper-cpp/vad/${VAD_MODEL}\` (the \`vad\` folder is created by the command).`,
    cmd: `curl -fL --create-dirs -o ~/.local/share/whisper-cpp/vad/${VAD_MODEL} ${VAD_URL}`,
  } : null,
].filter(Boolean);
const stopRecording = (pid) => exec("/bin/sh", ["-c", 'kill -INT "$(cat "$1" 2>/dev/null)" 2>/dev/null', "sh", pid], { timeout: 5000 }).catch(() => {});

export class Voice {
  // onText(text, cx) receives the transcript.
  // cx: the mod's init context, for the one check of what is installed (the button is grey until it says ready).
  // onReady(cx), optional: a check found everything installed after something was missing.
  constructor({ onText, onStatus, onReady }, cx) {
    this.onText = onText;
    this.onStatus = onStatus;
    this.onReady = onReady;
    this.state = null; // "rec" | "busy" while the mic button works.
    this.gen = 0; this.files = null;
    this.missing = null; // Set of what is missing ("ffmpeg", "whisper", "model"); null until checked; empty: ready
    this.setup = null; // the same Set while the mod shows setupCard() instead of its content
    this.check(cx, true);
  }

  get ready() { return this.missing != null && this.missing.size === 0; }

  start(cx) {
    if (this.state) return;
    if (this.missing?.size) { this.setup = this.missing; cx.notify(); return; }
    const base = `/tmp/herdr-voice-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const f = this.files = { pid: base + ".pid", wav: base + ".wav", meter: base + ".meter" }, gen = ++this.gen;
    this.state = "rec";
    this.onStatus("starting", cx);
    this.pollLevel(f, gen, cx);
    let outcome = null;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("/bin/sh", ["-c", RECORD, "sh", f.pid, f.wav, f.meter], { timeout: (VOICE_MAX + 10) * 1000 });
        if (gen !== this.gen) return;
        if (r.code === 4) { this.setup = this.missing = new Set(r.stdout.trim().split(/\s+/)); outcome = "setup"; return; }
        if (r.code !== 0 && r.code !== 255) throw new Error(`Recording failed (microphone access for Herdr?): ${(r.stderr || "").trim().slice(-200)}`);
        if (f.cancelled) return;
        if (!f.hasAudio) {
          const peak = await this.readPeak(f);
          if (gen !== this.gen || f.cancelled) return;
          if (peak === null) {
            if (f.stopping) { outcome = "empty"; return; }
            throw new Error("The microphone did not deliver audio");
          }
        }
        this.state = "busy";
        this.onStatus("recognizing", cx);
        const t = await exec("/bin/sh", ["-c", TRANSCRIBE, "sh", f.wav, VOICE_PROMPT], { timeout: 120000 });
        if (gen !== this.gen) return;
        if (t.code === 4) { outcome = "setup"; this.check(cx); return; } // removed meanwhile: the check shows the setup card
        if (t.code !== 0) throw new Error((t.stderr || t.stdout).trim().slice(-300));
        const text = t.stdout.replace(/\[[A-Z_ ]+\]/g, "").replace(/\s+/g, " ").trim();
        if (text) this.onText(text, cx);
        else outcome = "empty";
      } catch (e) {
        if (!f.cancelled) outcome = this.state === "rec" ? "microphoneError" : "recognitionError";
        if (gen === this.gen && !f.cancelled) notify({ title: "Voice input", body: String(e.message ?? e), level: "error" });
      } finally {
        exec("rm", ["-f", f.pid, f.wav, f.meter]).catch(() => {});
        if (gen === this.gen) { this.state = null; this.onStatus(outcome, cx); }
      }
    });
  }

  async readPeak(f) {
    const result = await exec("tail", ["-n", "6", f.meter], { timeout: 1000 }).catch(() => null);
    const match = result?.stdout.match(/lavfi\.astats\.Overall\.Peak_level=(-?inf|-?\d+(?:\.\d+)?)/g)?.at(-1);
    return match ? Number(match.split("=")[1]) : null;
  }

  pollLevel(f, gen, cx) {
    cx.timer.after(250, async (cx) => {
      if (gen !== this.gen || this.state !== "rec" || f.stopping) return;
      const peak = await this.readPeak(f);
      if (gen !== this.gen || this.state !== "rec" || f.stopping) return;
      if (peak !== null) {
        f.hasAudio = true;
        const level = Number.isFinite(peak) ? Math.max(0, Math.min(8, Math.ceil((peak + 55) / 6))) : 0;
        this.onStatus("recording", cx, level);
      }
      this.pollLevel(f, gen, cx);
    });
  }

  // Retry if the stop arrived before ffmpeg wrote its PID.
  stop(cx) {
    if (this.state !== "rec" || this.files.stopping) return;
    const f = this.files, gen = this.gen;
    f.stopping = true;
    stopRecording(f.pid);
    cx.timer.after(400, () => { if (gen === this.gen && this.state === "rec") stopRecording(f.pid); });
  }

  cancel(cx) {
    if (!this.state) return;
    if (this.state === "rec") {
      this.files.cancelled = true;
      this.stop(cx);
    } else {
      this.gen++;
      this.state = null;
      this.onStatus(null, cx);
    }
  }

  // The view goes: a running recording stops (the old task then finds a newer gen and only removes its files).
  async close() { this.gen++; if (this.state === "rec") await stopRecording(this.files.pid); }

  // What is installed: once from the constructor (quiet: only the button changes), again from "Check again".
  // ponytail: no re-check on a timer; installing while the mod is open needs "Check again" or a reopen.
  check(cx, quiet = false) {
    cx.spawn(async (cx) => {
      const r = await exec("/bin/sh", ["-c", MISSING + "echo $miss"], { timeout: 5000 }).catch(() => null);
      if (!r || r.code !== 0) return;
      const miss = r.stdout.trim(), was = this.ready, lacked = this.missing?.size > 0;
      this.missing = new Set(miss ? miss.split(/\s+/) : []);
      if (!miss) this.setup = null; else if (!quiet) this.setup = this.missing;
      if (!miss && lacked) this.onReady?.(cx);
      if (!quiet && !miss) notify({ title: "Voice input is ready", body: "Click the mic to record, then click it again to transcribe.", level: "success" });
      if (!quiet || was !== this.ready) cx.notify();
    });
  }

  // Voice input lacks a program or a model: what's missing, a numbered step with its command for each, a re-check.
  // onClose, optional: what Close does (a popup closes itself); default hides the card.
  setupCard(t, onClose) {
    const miss = this.setup, steps = setupSteps(miss), cmds = steps.map((s) => s.cmd);
    const status = (key, label) => h_flex().gap(4).child(div().text_color(miss.has(key) ? t.ansi1 : t.ansi2).child(miss.has(key) ? "✗" : "✓")).child(label);
    const button = (id, label, primary, onClick) => div().id(id).h(28).px(12).flex().items_center().justify_center().rounded(7).cursor_pointer().text_size(13)
      .bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground).hover((s) => s.opacity(0.9)).on_click(onClick).child(label);
    const step = (n, title, body) => v_flex().gap(4)
      .child(div().text_color(t.foreground).font_semibold().child(`${n}. ${title}`)).when(Boolean(body), (el) => el.child(body));
    return v_flex().p(12).gap(10).text_size(13).text_color(t.muted)
      .child(div().text_color(t.foreground).font_semibold().text_size(14).child("Dictation needs setup"))
      .child(div().child("Dictation records with ffmpeg and turns speech into text with whisper-cpp. Everything runs on this Mac, offline."))
      .child(h_flex().gap(12).text_size(12)
        .child(status("ffmpeg", "ffmpeg")).child(status("whisper", "whisper-cli")).child(status("model", "Whisper model")).child(status("vad", "speech detection")))
      .children(steps.map((s, i) => step(i + 1, s.title, v_flex().gap(6)
        .child(TextView.markdown(`voice-text-${s.id}`, s.text).selectable(true))
        .child(h_flex().gap(6).items_start()
          .child(div().flex_1().min_w(0).p(8).rounded(7).bg(t.raised).border_1().border_color(t.border)
            .child(TextView.markdown(`voice-cmd-${s.id}`, "```sh\n" + s.cmd + "\n```").selectable(true)))
          .child(button(`voice-copy-${s.id}`, "Copy", false, (_e, cx) => cx.write_to_clipboard(s.cmd)))))))
      .child(step(steps.length + 1, "Click Check again", div().child("The status bar stops showing \"Dictation needs setup\" when everything is in place.")))
      .child(h_flex().gap(6)
        .child(button("voice-copy", steps.length > 1 ? "Copy all commands" : "Copy command", true, (_e, cx) => cx.write_to_clipboard(cmds.join("\n"))))
        .child(button("voice-check", "Check again", false, (_e, cx) => this.check(cx)))
        .child(button("voice-close", "Close", false, (_e, cx) => { if (onClose) onClose(cx); else { this.setup = null; cx.notify(); } })))
      .child(div().text_size(12).text_color(t.dim).child("Run the commands in any terminal. macOS asks for microphone access for Herdr on the first recording."));
  }
}
