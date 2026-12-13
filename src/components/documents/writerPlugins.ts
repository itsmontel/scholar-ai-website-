import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';

/**
 * Two view-only layers the essay writer puts over a draft. Neither one is
 * part of the document, so nothing here is saved, exported or graded.
 *
 *  - ghost: the next few words, in grey at the cursor. Tab takes them,
 *    Escape or any other edit clears them, and typing the same letters
 *    walks through them.
 *  - coach: a slot under the heading being written (the coach card is
 *    rendered into it by React) and a coloured dot on each heading that has
 *    been checked.
 */

/* ── Ghost text ─────────────────────────────────────────────────── */
export interface Ghost { text: string; pos: number }
export const ghostKey = new PluginKey<Ghost | null>('wsGhost');

function acceptGhost(view: EditorView, onAccept?: (text: string) => void): boolean {
  const g = ghostKey.getState(view.state);
  if (!g) return false;
  const pos = Math.min(g.pos, view.state.doc.content.size);
  // A finished sentence is followed by a space, so the student just keeps typing.
  const text = /[.!?]$/.test(g.text) ? `${g.text} ` : g.text;
  view.dispatch(view.state.tr.insertText(text, pos).setMeta(ghostKey, null).scrollIntoView());
  view.focus();
  onAccept?.(g.text);
  return true;
}

export function ghostPlugin(onAccept?: (text: string) => void) {
  return new Plugin<Ghost | null>({
    key: ghostKey,
    state: {
      init: () => null,
      apply(tr, value) {
        const meta = tr.getMeta(ghostKey);
        if (meta !== undefined) return meta as Ghost | null;
        if (!value) return null;
        if (!tr.docChanged && !tr.selectionSet) return value;
        // Typing the suggestion's own letters keeps what is left of it.
        if (tr.docChanged && tr.selection.empty) {
          const start = tr.mapping.map(value.pos, -1);
          const at = tr.selection.from;
          if (at > start && at - start < value.text.length) {
            let typed = '';
            try { typed = tr.doc.textBetween(start, at, '\n'); } catch { typed = ''; }
            if (typed && value.text.startsWith(typed)) return { text: value.text.slice(typed.length), pos: at };
          }
        }
        return null;
      },
    },
    props: {
      decorations(state) {
        const g = ghostKey.getState(state);
        if (!g || g.pos > state.doc.content.size) return null;
        const widget = Decoration.widget(
          g.pos,
          (view) => {
            const el = document.createElement('span');
            el.className = 'ws-ghost';
            el.contentEditable = 'false';
            el.setAttribute('aria-hidden', 'true');
            el.textContent = g.text;
            const key = document.createElement('span');
            key.className = 'ws-ghost-key';
            key.textContent = 'Tab';
            el.appendChild(key);
            // Tapping it takes it, for phones and tablets with no Tab key.
            el.addEventListener('mousedown', (e) => { e.preventDefault(); acceptGhost(view, onAccept); });
            return el;
          },
          { side: 1, key: `ws-ghost:${g.text}`, ignoreSelection: true },
        );
        return DecorationSet.create(state.doc, [widget]);
      },
      handleKeyDown(view, event) {
        if (!ghostKey.getState(view.state)) return false;
        if (event.key === 'Tab' && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
          event.preventDefault();
          return acceptGhost(view, onAccept);
        }
        if (event.key === 'Escape') {
          view.dispatch(view.state.tr.setMeta(ghostKey, null));
          return true;
        }
        return false;
      },
    },
  });
}

/* ── Coach slot and heading lights ──────────────────────────────── */
export type Light = 'on_track' | 'nearly' | 'needs_work';
export interface CoachLayer {
  /** Where the coach card goes (just after the heading being written), or null for none. */
  slot: number | null;
  /** Checked headings: the position of each heading node and its verdict. */
  lights: { pos: number; verdict: Light; stale: boolean }[];
}
export const coachKey = new PluginKey<CoachLayer>('wsCoach');
const LIGHT_CLASS: Record<Light, string> = { on_track: 'ws-light-ok', nearly: 'ws-light-near', needs_work: 'ws-light-work' };

export function coachPlugin(slotEl: HTMLElement) {
  return new Plugin<CoachLayer>({
    key: coachKey,
    state: {
      init: () => ({ slot: null, lights: [] }),
      apply(tr, value) {
        const meta = tr.getMeta(coachKey) as CoachLayer | undefined;
        if (meta) return meta;
        if (!tr.docChanged) return value;
        return {
          slot: value.slot == null ? null : tr.mapping.map(value.slot, 1),
          lights: value.lights.map((l) => ({ ...l, pos: tr.mapping.map(l.pos, 1) })),
        };
      },
    },
    props: {
      decorations(state) {
        const layer = coachKey.getState(state);
        if (!layer) return null;
        const size = state.doc.content.size;
        const out: Decoration[] = [];
        for (const l of layer.lights) {
          const node = l.pos >= 0 && l.pos < size ? state.doc.nodeAt(l.pos) : null;
          if (node && node.type.name === 'heading') {
            out.push(Decoration.node(l.pos, l.pos + node.nodeSize, { class: `ws-light ${LIGHT_CLASS[l.verdict]}${l.stale ? ' ws-light-stale' : ''}` }));
          }
        }
        if (layer.slot != null && layer.slot <= size) {
          // Same element and key every time, so the card rendered into it survives edits.
          out.push(Decoration.widget(layer.slot, () => slotEl, { key: 'ws-coach-slot', side: -1, ignoreSelection: true, stopEvent: () => true }));
        }
        return out.length ? DecorationSet.create(state.doc, out) : null;
      },
    },
  });
}

/** True when two layers would draw the same thing, so no transaction is needed. */
export function sameLayer(a: CoachLayer | undefined, b: CoachLayer): boolean {
  if (!a || a.slot !== b.slot || a.lights.length !== b.lights.length) return false;
  return a.lights.every((l, i) => l.pos === b.lights[i].pos && l.verdict === b.lights[i].verdict && l.stale === b.lights[i].stale);
}
