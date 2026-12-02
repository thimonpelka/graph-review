import type { ChangeSetGroups, FileRef } from '../../lib/file-groups.js';

/**
 * Contract for the left-hand overview. M1 renders a grouped file list; M2 swaps in the
 * call-graph canvas behind the same props.
 */
export interface OverviewProps {
  changeSets: readonly ChangeSetGroups[];
  selected: FileRef | null;
  focused: boolean;
  onSelect(ref: FileRef): void;
}
