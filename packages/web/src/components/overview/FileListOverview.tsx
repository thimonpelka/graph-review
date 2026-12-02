import type { FileEntry } from '@review-tool/core/protocol';
import { useEffect, useRef, useState } from 'react';
import { sameFile } from '../../lib/file-groups.js';
import { StatusBadge } from '../StatusBadge.js';
import type { OverviewProps } from './types.js';

export function FileListOverview({ changeSets, selected, focused, onSelect }: OverviewProps) {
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
            return (
              <div key={key} className={`file-group file-group--${group.category}`}>
                <button
                  type="button"
                  className="file-group__header"
                  aria-expanded={!isCollapsed}
                  onClick={() => toggle(key)}
                >
                  <span className="file-group__chevron">{isCollapsed ? '▸' : '▾'}</span>
                  {group.title}
                  <span className="file-group__count">{group.files.length}</span>
                </button>
                {!isCollapsed &&
                  group.files.map((file) => (
                    <FileRow
                      key={file.path}
                      file={file}
                      selected={sameFile(selected, { changeSetId: cs.id, path: file.path })}
                      onClick={() => onSelect({ changeSetId: cs.id, path: file.path })}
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
  selected,
  onClick,
}: {
  file: FileEntry;
  selected: boolean;
  onClick(): void;
}) {
  const slash = file.path.lastIndexOf('/');
  const name = file.path.slice(slash + 1);
  const dir = slash >= 0 ? file.path.slice(0, slash) : '';
  return (
    <div
      role="treeitem"
      aria-selected={selected}
      className={`file-row${selected ? ' is-selected' : ''}`}
      onClick={onClick}
      title={
        file.oldPath && file.oldPath !== file.newPath ? `${file.oldPath} → ${file.path}` : file.path
      }
    >
      <StatusBadge status={file.status} />
      <span className="file-row__name">{name}</span>
      <span className="file-row__dir">{dir}</span>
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
