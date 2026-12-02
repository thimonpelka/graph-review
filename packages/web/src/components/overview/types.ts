import type { ChangeSetGroups, FileRef } from '../../lib/file-groups.js';

/** Props of the file-list overview (the alternative to the call graph). */
export interface OverviewProps {
  changeSets: readonly ChangeSetGroups[];
  selected: FileRef | null;
  focused: boolean;
  onSelect(ref: FileRef): void;
}
