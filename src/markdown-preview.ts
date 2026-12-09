import { syntaxTree } from '@codemirror/language';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import type { Range } from '@codemirror/state';

class BulletWidget extends WidgetType {
  toDOM(view: EditorView): HTMLElement {
    const fragment = view.dom.ownerDocument.adoptNode(createFragment());
    return fragment.createSpan({
      cls: 'jsvault-preview-list-marker', text: '•', attr: { 'aria-hidden': 'true' },
    });
  }
}

class TaskWidget extends WidgetType {
  constructor(private readonly from: number, private readonly checked: boolean) {
    super();
  }

  eq(other: TaskWidget): boolean {
    return this.from === other.from && this.checked === other.checked;
  }

  toDOM(view: EditorView): HTMLElement {
    const fragment = view.dom.ownerDocument.adoptNode(createFragment());
    const input = fragment.createEl('input', {
      cls: 'jsvault-preview-task', attr: { type: 'checkbox', 'aria-label': 'Task completed' },
    });
    input.checked = this.checked;
    input.disabled = view.state.readOnly;
    input.addEventListener('mousedown', event => event.preventDefault());
    input.addEventListener('change', () => {
      view.dispatch({ changes: { from: this.from + 1, to: this.from + 2, insert: input.checked ? 'x' : ' ' } });
    });
    return input;
  }
}

const bullet = Decoration.replace({ widget: new BulletWidget() });
const hiddenMarker = Decoration.replace({});
const bold = Decoration.mark({ class: 'jsvault-preview-bold' });
const italic = Decoration.mark({ class: 'jsvault-preview-italic' });
const listMarker = Decoration.mark({ class: 'jsvault-preview-list-marker' });
const heading = Array.from({ length: 6 }, (_, index) => Decoration.line({
  attributes: { class: `jsvault-preview-heading jsvault-preview-h${index + 1}` },
}));

function renderMarkdown(view: EditorView): DecorationSet {
  const { doc, selection } = view.state;
  const ranges: Range<Decoration>[] = [];
  const sourceSelected = (from: number, to: number) => {
    const start = doc.lineAt(from).from;
    const end = doc.lineAt(to).to;
    return selection.ranges.some(range => range.from <= end && range.to >= start);
  };

  syntaxTree(view.state).iterate({
    from: view.viewport.from,
    to: view.viewport.to,
    enter({ name, from, to, node }) {
      const headingLevel = /^(ATX|Setext)Heading([1-6])$/.exec(name);
      if (headingLevel) {
        const format = heading[Number(headingLevel[2]) - 1];
        if (!format) return;
        const first = doc.lineAt(from).number;
        const last = headingLevel[1] === 'ATX' ? first : doc.lineAt(to).number - 1;
        for (let number = first; number <= last; number++) {
          ranges.push(format.range(doc.line(number).from));
        }
      } else if (name === 'HeaderMark' && node.parent && !sourceSelected(node.parent.from, node.parent.to)) {
        const line = doc.lineAt(from);
        const before = line.text.slice(0, from - line.from);
        const after = line.text.slice(to - line.from);
        const leadingMark = node.parent.name.startsWith('ATX') && node.parent.from === from;
        const start = leadingMark ? from : from - (before.match(/[ \t]+$/)?.[0].length ?? 0);
        const end = leadingMark ? to + (after.match(/^[ \t]+/)?.[0].length ?? 0) : to;
        ranges.push(hiddenMarker.range(start, end));
      } else if (name === 'StrongEmphasis') {
        ranges.push(bold.range(from, to));
      } else if (name === 'Emphasis') {
        ranges.push(italic.range(from, to));
      } else if (name === 'EmphasisMark' && !sourceSelected(from, to)) {
        ranges.push(hiddenMarker.range(from, to));
      } else if (name === 'ListMark' && !sourceSelected(from, to)) {
        const task = node.parent?.getChild('Task')?.getChild('TaskMarker');
        if (task && doc.lineAt(from).number === doc.lineAt(task.from).number) {
          const checked = doc.sliceString(task.from + 1, task.from + 2).toLowerCase() === 'x';
          ranges.push(Decoration.replace({ widget: new TaskWidget(task.from, checked) }).range(from, task.to));
        } else {
          const decoration = to - from === 1 ? bullet : listMarker;
          ranges.push(decoration.range(from, to));
        }
      }
    },
  });
  return Decoration.set(ranges, true);
}

export const markdownPreview = ViewPlugin.fromClass(class {
  decorations: DecorationSet;

  constructor(view: EditorView) {
    this.decorations = renderMarkdown(view);
  }

  update(update: ViewUpdate): void {
    if (update.docChanged || update.viewportChanged || update.selectionSet ||
        syntaxTree(update.startState) !== syntaxTree(update.state)) {
      this.decorations = renderMarkdown(update.view);
    }
  }
}, { decorations: plugin => plugin.decorations });
