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

export function KeyLabel({ value }: { value: string }) {
  const text = value
    .split('+')
    .map((part) => SYMBOLS[part] ?? part)
    .join('+');
  return <kbd className="key">{text}</kbd>;
}
