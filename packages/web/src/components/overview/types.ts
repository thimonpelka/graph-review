import type { ReviewStateResponse } from '@review-tool/core/protocol';
import type { ChangeSetGroups, FileRef } from '../../lib/file-groups.js';

/** Props of the file-list overview (the alternative to the call graph). */
export interface OverviewProps {
  changeSets: readonly ChangeSetGroups[];
  selected: FileRef | null;
  focused: boolean;
  review: ReviewStateResponse | null;
  onSelect(ref: FileRef): void;
  onSetViewed(changeSetId: string, paths: readonly string[], viewed: boolean): void;
}
