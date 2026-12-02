import type { FileCommentCounts } from '@graph-review/core/comments';
import type { ReviewStateResponse } from '@graph-review/core/protocol';
import type { ChangeSetGroups, FileRef } from '../../lib/file-groups.js';

/** Props of the file-list overview (the alternative to the call graph). */
export interface OverviewProps {
  changeSets: readonly ChangeSetGroups[];
  selected: FileRef | null;
  focused: boolean;
  review: ReviewStateResponse | null;
  /** Open threads and the viewer's drafts per path. */
  commentCounts: ReadonlyMap<string, FileCommentCounts>;
  onSelect(ref: FileRef): void;
  onSetViewed(changeSetId: string, paths: readonly string[], viewed: boolean): void;
}
