import type { FileCommentCounts } from '@graph-review/core/comments';
import type { FileEntry, FileReview } from '@graph-review/core/protocol';
import { useEffect, useRef, useState } from 'react';
import { sameFile } from '../../lib/file-groups.js';
import { layerStyle, useLayers } from '../../lib/layers.js';
import { reviewOf } from '../../lib/review.js';
import { CommentBadge } from '../comments/CommentBadge.js';
import { StatusBadge } from '../StatusBadge.js';
import { ChangedBadge, ViewedBox } from '../ViewedBox.js';
import type { OverviewProps } from './types.js';

export function FileListOverview({
  changeSets,
  selected,
  focused,
  review,
  commentCounts,
  onSelect,
  onSetViewed,
}: OverviewProps) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  const toggle = (key: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <div className={`file-list${focused ? ' is-focused' : ''}`} ref={listRef} role="tree">
      {changeSets.map((cs) => (
        <section key={cs.id} className="file-list__changeset">
          {changeSets.length > 1 && <h3 className="file-list__changeset-title">{cs.label}</h3>}
          {cs.groups.map((group) => {
            const key = `${cs.id}:${group.category}`;
            const isCollapsed = collapsed.has(key);
            const reviewFor = (path: string) => reviewOf(review, { changeSetId: cs.id, path });
            const unviewed = group.files
              .filter((f) => reviewFor(f.path)?.status !== 'viewed')
              .map((f) => f.path);
            const viewedCount = group.files.length - unviewed.length;
            return (
              <div key={key} className={`file-group file-group--${group.category}`}>
                <div className="file-group__bar">
                  <button
                    type="button"
                    className="file-group__header"
                    aria-expanded={!isCollapsed}
                    onClick={() => toggle(key)}
                  >
                    <span className="file-group__chevron">{isCollapsed ? '▸' : '▾'}</span>
                    {group.title}
                    <span className="file-group__count">
                      {viewedCount}/{group.files.length}
                    </span>
                  </button>
                  {group.category === 'generated' && review && unviewed.length > 0 && (
                    <button
                      type="button"
                      className="link-button file-group__bulk"
                      onClick={() => onSetViewed(cs.id, unviewed, true)}
                    >
                      mark all viewed
                    </button>
                  )}
                </div>
                {!isCollapsed &&
                  group.files.map((file) => (
                    <FileRow
                      key={file.path}
                      file={file}
                      review={reviewFor(file.path)}
                      comments={commentCounts.get(file.path)}
                      selected={sameFile(selected, { changeSetId: cs.id, path: file.path })}
                      onClick={() => onSelect({ changeSetId: cs.id, path: file.path })}
                      onViewed={(viewed) => onSetViewed(cs.id, [file.path], viewed)}
                    />
                  ))}
              </div>
            );
          })}
        </section>
      ))}
    </div>
  );
}

function FileRow({
  file,
  review,
  comments,
  selected,
  onClick,
  onViewed,
}: {
  file: FileEntry;
  review: FileReview | null;
  comments: FileCommentCounts | undefined;
  selected: boolean;
  onClick(): void;
  onViewed(viewed: boolean): void;
}) {
  const slash = file.path.lastIndexOf('/');
  const name = file.path.slice(slash + 1);
  const dir = slash >= 0 ? file.path.slice(0, slash) : '';
  const layerColor = useLayers().colorOf(file.layer);
  return (
    <div
      role="treeitem"
      aria-selected={selected}
      className={`file-row${selected ? ' is-selected' : ''}${review?.status === 'viewed' ? ' is-viewed' : ''}`}
      onClick={onClick}
      title={
        file.oldPath && file.oldPath !== file.newPath ? `${file.oldPath} → ${file.path}` : file.path
      }
    >
      <ViewedBox review={review} onChange={onViewed} />
      <StatusBadge status={file.status} />
      <span className="file-row__name">
        {layerColor && (
          <span className="layer-dot" style={layerStyle(layerColor)} title={file.layer} />
        )}
        {name}
      </span>
      <span className="file-row__dir">{dir}</span>
      <span className="file-row__badges">
        {review?.status === 'changed-since-viewed' && <ChangedBadge />}
        <CommentBadge counts={comments} />
      </span>
      <span className="file-row__stats">
        {file.binary ? (
          <span className="muted">bin</span>
        ) : (
          <>
            {file.additions > 0 && <span className="add">+{file.additions}</span>}
            {file.deletions > 0 && <span className="del">−{file.deletions}</span>}
          </>
        )}
      </span>
    </div>
  );
}
