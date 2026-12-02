import type { MouseEvent } from 'react';

/** Opens links in a new tab instead of navigating the review away. */
function openLinksExternally(event: MouseEvent<HTMLDivElement>) {
  const link = (event.target as HTMLElement).closest('a');
  if (!link?.href) return;
  event.preventDefault();
  window.open(link.href, '_blank', 'noopener,noreferrer');
}

/**
 * Markdown as GitHub rendered it (`bodyHTML`, or the `/markdown` API for previews). GitHub
 * sanitizes this HTML for its own pages, so it is inserted as is.
 */
export function GitHubHtml({ html }: { html: string }) {
  return (
    <div
      className="markdown-body"
      onClick={openLinksExternally}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
