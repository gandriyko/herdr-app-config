import { EditorState, InputState, TextareaState } from "gpui-base";
import { nextCommand, setShared, shared } from "herdr";

// Contract with status-copy: only the field token and its owning mod are shared.
const FOCUS = "status-copy.inputFocus";
const PENDING = "status-copy.dictationTarget";

export class DictationInputs {
  constructor(mod, cx) {
    this.mod = mod;
    this.active = null;
    cx.spawn(async (cx) => {
      for (;;) {
        if (await nextCommand() !== "paste-dictation") continue;
        const target = this.active;
        if (!target?.accepts || shared(FOCUS)?.id !== target.id || shared(PENDING) !== target.id) continue;
        setShared(PENDING, null);
        const text = cx.read_from_clipboard();
        if (text) {
          target.input.replace(text);
          cx.notify();
        }
      }
    });
  }

  input(options, accepts = true) {
    return this.track(InputState.new(options), accepts);
  }

  textarea(options) {
    return this.track(TextareaState.new(options), true);
  }

  editor(options) {
    return this.track(EditorState.new(options), !options.readonly);
  }

  track(input, accepts) {
    input.on("focus", () => {
      const id = `${this.mod}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
      this.active = { id, input, accepts };
      setShared(FOCUS, { id, mod: this.mod, accepts });
    });
    input.on("blur", () => this.clear(input));
    return input;
  }

  clear(input = this.active?.input) {
    if (!this.active || this.active.input !== input) return;
    if (shared(FOCUS)?.id === this.active.id) setShared(FOCUS, null);
    this.active = null;
  }

  release(input) {
    if (!input) return;
    this.clear(input);
    input.release();
  }
}
