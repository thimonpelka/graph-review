import type { ActionDefinition } from './registry.js';

/** Every keyboard action in the app. Components bind handlers by id. */
export const ACTIONS = [
  // Navigation (everywhere outside overlays): the same keys in the overview and the diff.
  {
    id: 'file.next',
    keys: ['j'],
    contextKeys: { overview: ['ArrowDown', 'j'] },
    label: 'file',
    description:
      'Open the next file: graph cards in visual order (columns left to right, then the side groups) in graph mode, the list order in file-list mode',
    hint: true,
    hintGroup: 'file',
  },
  {
    id: 'file.prev',
    keys: ['k'],
    contextKeys: { overview: ['ArrowUp', 'k'] },
    label: 'file',
    description: 'Open the previous file (same order)',
    hint: true,
    hintGroup: 'file',
  },
  {
    id: 'hunk.next',
    keys: ['J'],
    label: 'next hunk',
    description: 'Jump to the next change in the diff',
    hint: true,
    hintGroup: 'hunk',
  },
  {
    id: 'hunk.prev',
    keys: ['K'],
    label: 'prev hunk',
    description: 'Jump to the previous change in the diff',
    hint: true,
    hintGroup: 'hunk',
  },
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
      'Go forward again after N; otherwise to the next file that needs review: graph cards in call order (columns left to right, top to bottom), then the side groups; generated files are skipped',
    hint: true,
  },
  {
    id: 'review.prevVisited',
    keys: ['N'],
    label: 'back',
    description: 'Go back to the previously visited file (like browser Back; n goes forward again)',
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
    id: 'review.viewedAndNext',
    keys: ['V'],
    label: 'viewed + next',
    description:
      'Mark the current file viewed and go to the next file that needs review (v, then n)',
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
    keys: ['ArrowLeft', 'h'],
    label: 'callers',
    description: 'Go to the first caller of the selected symbol or file (pans the graph)',
    contexts: ['overview'],
    hint: true,
  },
  {
    id: 'graph.callees',
    keys: ['ArrowRight', 'l'],
    label: 'callees',
    description: 'Go to the first callee of the selected symbol or file (pans the graph)',
    contexts: ['overview'],
    hint: true,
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
    keys: ['ArrowDown', 'j'],
    label: 'move',
    description: 'Move the cursor down',
    contexts: ['picker'],
    hint: true,
    hintGroup: 'move',
  },
  {
    id: 'picker.up',
    keys: ['ArrowUp', 'k'],
    label: 'move',
    description: 'Move the cursor up',
    contexts: ['picker'],
    hint: true,
    hintGroup: 'move',
  },
  {
    id: 'picker.extendDown',
    keys: ['Shift+ArrowDown', 'J'],
    label: 'extend',
    description: 'Extend the range selection down',
    contexts: ['picker'],
    hint: true,
    hintGroup: 'extend',
  },
  {
    id: 'picker.extendUp',
    keys: ['Shift+ArrowUp', 'K'],
    label: 'extend',
    description: 'Extend the range selection up',
    contexts: ['picker'],
    hint: true,
    hintGroup: 'extend',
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
    description: 'Show the whole comparison (applies and closes the picker)',
    contexts: ['picker'],
    hint: true,
  },
  {
    id: 'picker.sinceLastReview',
    keys: ['s'],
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
    description: 'Leave the editor; the text is kept as a draft',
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

  // Layer highlighting (only when the config defines layers)
  {
    id: 'graph.toggleLayers',
    keys: ['L'],
    label: 'layers',
    description:
      'Toggle layer highlighting: column bands, card stripes and file-list dots in the layer colors',
  },

  // Impact view (graph mode): the selected file or symbol in the middle, its callers left and
  // its callees right, across the whole repository. Hints show only while the view is open.
  {
    id: 'impact.toggle',
    keys: ['i'],
    label: 'impact',
    description:
      'Toggle the impact view of the selected file or symbol: callers to the left, callees to the right, across the whole repository (not only the change set). i again returns to the review graph and its viewport',
    hint: true,
  },
  {
    id: 'impact.leave',
    keys: ['Escape'],
    label: 'leave impact',
    description: 'Impact view: back to the review graph and its viewport',
    contexts: ['overview', 'diff'],
    hint: true,
    mode: 'impact',
  },
  {
    id: 'impact.refocus',
    keys: ['Enter'],
    label: 're-focus',
    description:
      'Impact view: centre the view on the selected card or symbol (or double-click it; a "+N more" stub re-focuses on its card). Recorded in the history: N goes back to the previous focus',
    contexts: ['overview'],
    hint: true,
    mode: 'impact',
  },
  {
    id: 'impact.upLess',
    keys: ['['],
    label: 'callers depth −',
    description: 'Impact view: one caller level less (never below 1)',
    hint: true,
    hintGroup: 'callers depth',
    mode: 'impact',
  },
  {
    id: 'impact.upMore',
    keys: [']'],
    label: 'callers depth +',
    description: 'Impact view: one caller level more',
    hint: true,
    hintGroup: 'callers depth',
    mode: 'impact',
  },
  {
    id: 'impact.downLess',
    keys: ['{'],
    label: 'callees depth −',
    description: 'Impact view: one callee level less (never below 1)',
    hint: true,
    hintGroup: 'callees depth',
    mode: 'impact',
  },
  {
    id: 'impact.downMore',
    keys: ['}'],
    label: 'callees depth +',
    description: 'Impact view: one callee level more',
    hint: true,
    hintGroup: 'callees depth',
    mode: 'impact',
  },
] as const satisfies readonly ActionDefinition[];

export type ActionId = (typeof ACTIONS)[number]['id'];
