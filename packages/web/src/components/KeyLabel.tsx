import { Fragment } from 'react';

const SYMBOLS: Record<string, string> = {
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Escape: 'Esc',
  Enter: '⏎',
  Space: 'Space',
  Tab: 'Tab',
};

/** Display text of a normalized key (`Shift+ArrowDown` → `Shift+↓`). */
export function keyText(value: string): string {
  return value
    .split('+')
    .map((part) => SYMBOLS[part] ?? part)
    .join('+');
}

export function KeyLabel({ value }: { value: string }) {
  return <kbd className="key">{keyText(value)}</kbd>;
}

/** Alternative keys for one action, separated by `/` (`←/h`). */
export function KeyList({ keys }: { keys: readonly string[] }) {
  return (
    <>
      {keys.map((key, i) => (
        <Fragment key={key}>
          {i > 0 && <span className="key-sep">/</span>}
          <KeyLabel value={key} />
        </Fragment>
      ))}
    </>
  );
}
