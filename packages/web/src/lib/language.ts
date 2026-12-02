/** highlight.js language ids by file extension (the diff renderer uses lowlight). */
const BY_EXTENSION: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  cs: 'csharp',
  csproj: 'xml',
  props: 'xml',
  targets: 'xml',
  xml: 'xml',
  html: 'xml',
  svg: 'xml',
  json: 'json',
  md: 'markdown',
  yml: 'yaml',
  yaml: 'yaml',
  css: 'css',
  scss: 'scss',
  less: 'less',
  sql: 'sql',
  sh: 'bash',
  py: 'python',
  go: 'go',
  rs: 'rust',
  java: 'java',
  kt: 'kotlin',
  rb: 'ruby',
  php: 'php',
  cshtml: 'xml',
  razor: 'xml',
};

export function languageOf(path: string): string {
  const name = path.split('/').pop() ?? path;
  const extension = name.includes('.') ? (name.split('.').pop() ?? '').toLowerCase() : '';
  return BY_EXTENSION[extension] ?? 'plaintext';
}
