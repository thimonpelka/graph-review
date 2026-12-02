import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useAction } from '../../keymap/KeymapProvider.js';
import { useCommentsUi } from './CommentsContext.js';
import { GitHubHtml } from './GitHubHtml.js';

export interface CommentEditorProps {
  draftKey: string;
  submitLabel: string;
  onSubmit(body: string): Promise<void>;
  /** Shown above the buttons, e.g. that the comment is published at once. */
  note?: ReactNode;
  /** Asks for this confirmation before sending. */
  confirm?: string;
  placeholder?: string;
  /** Hide buttons and errors (the owner shows its own); Ctrl+Enter still submits. */
  bare?: boolean;
  /** Whether an empty body may be submitted. */
  allowEmpty?: boolean;
}

/**
 * Markdown editor with a GitHub-rendered preview. The text lives in the draft store, so it
 * survives reloads and refreshes of the threads around it; it is discarded once sent.
 */
export function CommentEditor(props: CommentEditorProps) {
  const { draftKey, submitLabel, onSubmit, note, confirm, placeholder, bare, allowEmpty } = props;
  const { drafts, draftMap, actions, blocker, setEditorFocused } = useCommentsUi();
  const body = draftMap.get(draftKey)?.body ?? '';
  const [tab, setTab] = useState<'write' | 'preview'>('write');
  const [preview, setPreview] = useState<{ text: string; html: string | null; error?: string }>();
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!drafts.takeFocus(draftKey)) return;
    textRef.current?.focus();
    textRef.current?.scrollIntoView({ block: 'nearest' });
  }, [drafts, draftKey]);

  useEffect(() => () => setEditorFocused(false), [setEditorFocused]);

  const showPreview = () => {
    setTab('preview');
    if (preview?.text === body) return;
    setPreview({ text: body, html: null });
    actions.preview(body).then(
      (html) => setPreview((p) => (p?.text === body ? { text: body, html } : p)),
      (e: Error) =>
        setPreview((p) => (p?.text === body ? { text: body, html: null, error: e.message } : p)),
    );
  };

  const submit = async () => {
    if (busy) return;
    if (blocker) return setError(blocker);
    if (!body.trim() && !allowEmpty) return setError('Write something first.');
    if (confirm && !confirming) return setConfirming(true);
    setBusy(true);
    setError(null);
    try {
      await onSubmit(body.trim());
      drafts.discard(draftKey);
    } catch (e) {
      setError((e as Error).message);
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  };
  const cancel = () => drafts.discard(draftKey);

  useAction('editor.save', () => void submit(), focused);
  useAction('editor.leave', () => textRef.current?.blur(), focused);

  return (
    <div className="comment-editor comment-ui">
      <div className="comment-editor__tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'write'}
          onClick={() => setTab('write')}
        >
          Write
        </button>
        <button type="button" role="tab" aria-selected={tab === 'preview'} onClick={showPreview}>
          Preview
        </button>
      </div>
      {tab === 'write' ? (
        <textarea
          ref={textRef}
          className="comment-editor__text"
          value={body}
          placeholder={placeholder ?? 'Leave a comment (Markdown)'}
          rows={Math.min(14, Math.max(3, body.split('\n').length + 1))}
          onChange={(event) => {
            drafts.setBody(draftKey, event.target.value);
            setConfirming(false);
          }}
          onFocus={() => {
            setFocused(true);
            setEditorFocused(true);
          }}
          onBlur={() => {
            setFocused(false);
            setEditorFocused(false);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              void submit();
            } else if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              event.currentTarget.blur();
            }
          }}
        />
      ) : (
        <div className="comment-editor__preview">
          {!body.trim() ? (
            <span className="muted">Nothing to preview.</span>
          ) : preview?.html ? (
            <GitHubHtml html={preview.html} />
          ) : preview?.error ? (
            <span className="notice--error">Preview failed: {preview.error}</span>
          ) : (
            <span className="muted">Rendering…</span>
          )}
        </div>
      )}
      {note && <div className="comment-editor__note">{note}</div>}
      {error && !bare && (
        <div className="comment-editor__error" role="alert">
          {error}
        </div>
      )}
      {!bare && (
        <div className="comment-editor__actions">
          <span className="muted comment-editor__keys">Ctrl+Enter to save · Esc to leave</span>
          <button type="button" className="button" onClick={cancel} disabled={busy}>
            Cancel
          </button>
          {confirming ? (
            <>
              <span className="comment-editor__confirm">{confirm}</span>
              <button type="button" className="button" onClick={() => setConfirming(false)}>
                Back
              </button>
              <button
                type="button"
                className="button button--danger"
                onClick={() => void submit()}
                disabled={busy}
              >
                {busy ? 'Posting…' : 'Post now'}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="button button--primary"
              onClick={() => void submit()}
              disabled={busy || !!blocker}
              title={blocker ?? undefined}
            >
              {busy ? 'Saving…' : submitLabel}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
