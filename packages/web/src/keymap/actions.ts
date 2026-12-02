import type { ActionDefinition } from './registry.js';

/** Every keyboard action in the app. Components bind handlers by id. */
export const ACTIONS = [
  // Navigation (everywhere outside overlays)
  {
    id: 'hunk.next',
    keys: ['j'],
    label: 'next hunk',
    description: 'Jump to the next change in the diff',
    hint: true,
  },
  {
    id: 'hunk.prev',
    keys: ['k'],
    label: 'prev hunk',
    description: 'Jump to the previous change in the diff',
    hint: true,
  },
  { id: 'file.next', keys: ['J'], label: 'next file', description: 'Open the next file' },
  { id: 'file.prev', keys: ['K'], label: 'prev file', description: 'Open the previous file' },
  {
    id: 'focus.toggle',
    keys: ['Tab'],
    label: 'switch pane',
    description: 'Move focus between the overview and the diff',
    hint: true,
  },
  {
    id: 'diff.toggleMode',
    keys: ['s'],
    label: 'split/unified',
    description: 'Toggle split and unified diff layout',
    hint: true,
  },
  {
    id: 'diff.toggleWrap',
    keys: ['w'],
    label: 'wrap',
    description: 'Toggle line wrapping in the diff',
  },
  {
    id: 'review.nextUnreviewed',
    keys: ['n'],
    label: 'next unreviewed',
    description:
      'Go to the next file that needs review: graph cards in call order (columns left to right, top to bottom), then the side groups; generated files are skipped',
    hint: true,
  },
  {
    id: 'review.toggleViewed',
    keys: ['v'],
    label: 'viewed',
    description: 'Toggle the Viewed mark of the current file (synced with GitHub in PR mode)',
    hint: true,
  },
  {
    id: 'review.refresh',
    keys: ['r'],
    label: 'refresh',
    description: "Refetch GitHub's viewed state and the review threads (PR mode)",
  },
  {
    id: 'review.reload',
    keys: ['R'],
    label: 'reload',
    description:
      'Reload the comparison in place (e.g. new commits pushed to the PR): fetches, recomputes the diff and graph, re-checks viewed files; selection and drafts stay',
  },
  {
    id: 'window.popOut',
    keys: ['o'],
    label: 'pop out',
    description:
      'Open the focused pane (graph or diff) in its own window, or dock a pop-out back into the main window',
  },
  {
    id: 'comment.add',
    keys: ['c'],
    label: 'comment',
    description:
      'Comment on the selected lines (click a line, shift-click or select text for a range), or on the whole file when no line is selected. Lines outside the PR diff get a PR comment with a permalink',
    hint: true,
  },
  {
    id: 'review.finish',
    keys: ['f'],
    label: 'finish review',
    description: 'Submit your review: comment, approve or request changes (PR mode)',
    hint: true,
  },
  {
    id: 'picker.open',
    keys: ['p'],
    label: 'commits',
    description: 'Open the commit picker',
    hint: true,
  },
  { id: 'theme.toggle', keys: ['t'], label: 'theme', description: 'Toggle light and dark theme' },
  {
    id: 'help.toggle',
    keys: ['?'],
    label: 'help',
    description: 'Show all keybindings',
    hint: true,
  },

  // Overview (call graph or file list)
  {
    id: 'graph.callers',
    keys: ['ArrowLeft'],
    label: 'callers',
    description: 'Go to the first caller of the selected symbol or file (pans the graph)',
    contexts: ['overview'],
    hint: true,
  },
  {
    id: 'graph.callees',
    keys: ['ArrowRight'],
    label: 'callees',
    description: 'Go to the first callee of the selected symbol or file (pans the graph)',
    contexts: ['overview'],
    hint: true,
  },
  {
    id: 'overview.down',
    keys: ['ArrowDown'],
    label: 'select',
    description: 'Select the next file (graph: next card left to right)',
    contexts: ['overview'],
    hint: true,
  },
  {
    id: 'overview.up',
    keys: ['ArrowUp'],
    label: 'select',
    description: 'Select the previous file',
    contexts: ['overview'],
  },
  {
    id: 'overview.toggleMode',
    keys: ['g'],
    label: 'graph/files',
    description: 'Switch the overview between call graph and file list',
    contexts: ['overview'],
    hint: true,
  },
  {
    id: 'overview.open',
    keys: ['Enter'],
    label: 'open diff',
    description: 'Focus the diff of the selected file',
    contexts: ['overview'],
    hint: true,
  },

  // Commit picker
  {
    id: 'picker.down',
    keys: ['ArrowDown'],
    label: 'move',
    description: 'Move the cursor down',
    contexts: ['picker'],
    hint: true,
  },
  {
    id: 'picker.up',
    keys: ['ArrowUp'],
    label: 'move',
    description: 'Move the cursor up',
    contexts: ['picker'],
  },
  {
    id: 'picker.extendDown',
    keys: ['Shift+ArrowDown'],
    label: 'extend',
    description: 'Extend the range selection down',
    contexts: ['picker'],
    hint: true,
  },
  {
    id: 'picker.extendUp',
    keys: ['Shift+ArrowUp'],
    label: 'extend',
    description: 'Extend the range selection up',
    contexts: ['picker'],
  },
  {
    id: 'picker.toggle',
    keys: ['Space'],
    label: 'toggle',
    description: 'Toggle the commit under the cursor (non-contiguous)',
    contexts: ['picker'],
    hint: true,
  },
  {
    id: 'picker.all',
    keys: ['a'],
    label: 'all commits',
    description: 'Select the whole comparison',
    contexts: ['picker'],
    hint: true,
  },
  {
    id: 'picker.sinceLastReview',
    keys: ['l'],
    label: 'since last review',
    description: 'Select the commits since your last submitted review (PR mode)',
    contexts: ['picker'],
    hint: true,
  },
  {
    id: 'picker.apply',
    keys: ['Enter'],
    label: 'apply',
    description: 'Show the selected commits',
    contexts: ['picker'],
    hint: true,
  },
  {
    id: 'picker.close',
    keys: ['Escape'],
    label: 'close',
    description: 'Close the picker without changes',
    contexts: ['picker'],
    hint: true,
  },

  // Comment editor (handled by the editor itself; listed for the hint bar and help)
  {
    id: 'editor.save',
    keys: ['Ctrl+Enter'],
    label: 'save',
    description: 'Save the comment (or submit the review in the finish panel)',
    contexts: ['editor'],
    hint: true,
  },
  {
    id: 'editor.leave',
    keys: ['Escape'],
    label: 'leave editor',
    description: 'Leave the editor; the text is kept as a local draft',
    contexts: ['editor'],
    hint: true,
  },

  // Finish review panel
  {
    id: 'finish.close',
    keys: ['Escape'],
    label: 'close',
    description: 'Close the finish-review panel (the summary is kept)',
    contexts: ['finish'],
    hint: true,
  },

  // Help overlay
  {
    id: 'help.close',
    keys: ['Escape', '?'],
    label: 'close',
    description: 'Close help',
    contexts: ['help'],
    hint: true,
  },
] as const satisfies readonly ActionDefinition[];

export type ActionId = (typeof ACTIONS)[number]['id'];
