import { describe, expect, it } from 'vitest';
import { parseUnifiedDiff } from '@graph-review/git';

const OID_A = 'a'.repeat(40);
const OID_B = 'b'.repeat(40);
const ZERO = '0'.repeat(40);

function diff(...lines: string[]): string {
  return `${lines.join('\n')}\n`;
}

describe('parseUnifiedDiff', () => {
  it('parses a modification with line numbers and section headings', () => {
    const [file] = parseUnifiedDiff(
      diff(
        'diff --git a/src/app.ts b/src/app.ts',
        `index ${OID_A}..${OID_B} 100644`,
        '--- a/src/app.ts',
        '+++ b/src/app.ts',
        '@@ -1,3 +1,4 @@ function main() {',
        ' const a = 1;',
        '-const b = 2;',
        '+const b = 3;',
        '+const c = 4;',
        ' export {};',
      ),
    );
    expect(file).toMatchObject({
      path: 'src/app.ts',
      oldPath: 'src/app.ts',
      newPath: 'src/app.ts',
      status: 'modified',
      oldBlob: OID_A,
      newBlob: OID_B,
      oldMode: '100644',
      newMode: '100644',
      additions: 2,
      deletions: 1,
      binary: false,
    });
    expect(file?.hunks).toHaveLength(1);
    const hunk = file!.hunks[0]!;
    expect(hunk).toMatchObject({ oldStart: 1, oldLines: 3, newStart: 1, newLines: 4 });
    expect(hunk.section).toBe('function main() {');
    expect(hunk.lines.map((l) => [l.kind, l.oldLine, l.newLine])).toEqual([
      ['context', 1, 1],
      ['del', 2, null],
      ['add', null, 2],
      ['add', null, 3],
      ['context', 3, 4],
    ]);
  });

  it('parses added and deleted files', () => {
    const files = parseUnifiedDiff(
      diff(
        'diff --git a/new.txt b/new.txt',
        'new file mode 100644',
        `index ${ZERO}..${OID_B}`,
        '--- /dev/null',
        '+++ b/new.txt',
        '@@ -0,0 +1 @@',
        '+hello',
        'diff --git a/old.txt b/old.txt',
        'deleted file mode 100755',
        `index ${OID_A}..${ZERO}`,
        '--- a/old.txt',
        '+++ /dev/null',
        '@@ -1,2 +0,0 @@',
        '-bye',
        '-now',
      ),
    );
    expect(
      files.map((f) => [f.status, f.path, f.oldPath, f.newPath, f.oldBlob, f.newBlob]),
    ).toEqual([
      ['added', 'new.txt', null, 'new.txt', null, OID_B],
      ['deleted', 'old.txt', 'old.txt', null, OID_A, null],
    ]);
    expect(files[0]).toMatchObject({ newMode: '100644', oldMode: null, additions: 1 });
    expect(files[1]).toMatchObject({ oldMode: '100755', deletions: 2 });
  });

  it('parses pure renames and renames with edits', () => {
    const files = parseUnifiedDiff(
      diff(
        'diff --git a/a.txt b/b.txt',
        'similarity index 100%',
        'rename from a.txt',
        'rename to b.txt',
        'diff --git a/dir/x.cs b/dir2/x.cs',
        'similarity index 87%',
        'rename from dir/x.cs',
        'rename to dir2/x.cs',
        `index ${OID_A}..${OID_B} 100644`,
        '--- a/dir/x.cs',
        '+++ b/dir2/x.cs',
        '@@ -1 +1 @@',
        '-namespace A;',
        '+namespace B;',
      ),
    );
    expect(files[0]).toMatchObject({
      status: 'renamed',
      oldPath: 'a.txt',
      newPath: 'b.txt',
      path: 'b.txt',
      similarity: 100,
      hunks: [],
    });
    expect(files[1]).toMatchObject({
      status: 'renamed',
      oldPath: 'dir/x.cs',
      newPath: 'dir2/x.cs',
      similarity: 87,
      additions: 1,
      deletions: 1,
    });
  });

  it('parses binary files, mode changes and type changes', () => {
    const files = parseUnifiedDiff(
      diff(
        'diff --git a/img.png b/img.png',
        `index ${OID_A}..${OID_B} 100644`,
        'Binary files a/img.png and b/img.png differ',
        'diff --git a/run.sh b/run.sh',
        'old mode 100644',
        'new mode 100755',
        'diff --git a/link b/link',
        'old mode 100644',
        'new mode 120000',
        `index ${OID_A}..${OID_B}`,
        '--- a/link',
        '+++ b/link',
        '@@ -1 +1 @@',
        '-content',
        '+target',
        '\\ No newline at end of file',
      ),
    );
    expect(files[0]).toMatchObject({
      path: 'img.png',
      binary: true,
      status: 'modified',
      hunks: [],
    });
    expect(files[1]).toMatchObject({
      path: 'run.sh',
      status: 'modified',
      oldMode: '100644',
      newMode: '100755',
      hunks: [],
    });
    expect(files[2]).toMatchObject({ path: 'link', status: 'type-changed' });
    expect(files[2]!.hunks[0]!.lines.at(-1)).toMatchObject({ kind: 'add', noNewlineAtEof: true });
  });

  it('attributes "no newline" markers to the correct side', () => {
    const [file] = parseUnifiedDiff(
      diff(
        'diff --git a/f b/f',
        `index ${OID_A}..${OID_B} 100644`,
        '--- a/f',
        '+++ b/f',
        '@@ -1,2 +1,2 @@',
        ' keep',
        '-last',
        '\\ No newline at end of file',
        '+last',
      ),
    );
    const lines = file!.hunks[0]!.lines;
    expect(lines[1]).toMatchObject({ kind: 'del', noNewlineAtEof: true });
    expect(lines[2]).toMatchObject({ kind: 'add', noNewlineAtEof: false });
  });

  it('decodes quoted paths with spaces, escapes and UTF-8 octal bytes', () => {
    const files = parseUnifiedDiff(
      diff(
        'diff --git "a/sp ace/t\\tab.txt" "b/sp ace/t\\tab.txt"',
        'new file mode 100644',
        `index ${ZERO}..${OID_B}`,
        '--- /dev/null',
        '+++ "b/sp ace/t\\tab.txt"',
        '@@ -0,0 +1 @@',
        '+x',
        'diff --git a/with space.txt b/with space.txt',
        `index ${OID_A}..${OID_B} 100644`,
        '--- a/with space.txt\t',
        '+++ b/with space.txt\t',
        '@@ -1 +1 @@',
        '-a',
        '+b',
      ),
    );
    expect(files.map((f) => f.path)).toEqual(['sp ace/t\tab.txt', 'with space.txt']);
    expect(
      parseUnifiedDiff(
        diff(
          'diff --git "a/caf\\303\\251.md" "b/caf\\303\\251.md"',
          'old mode 100644',
          'new mode 100755',
        ),
      )[0]?.path,
    ).toBe('café.md');
  });

  it('keeps lines that look like headers inside hunks', () => {
    const [file] = parseUnifiedDiff(
      diff(
        'diff --git a/a.md b/a.md',
        `index ${OID_A}..${OID_B} 100644`,
        '--- a/a.md',
        '+++ b/a.md',
        '@@ -1,2 +1,2 @@',
        '---- a heading rule',
        '+++++ plus',
        ' ',
      ),
    );
    expect(file!.hunks[0]!.lines.map((l) => [l.kind, l.text])).toEqual([
      ['del', '--- a heading rule'],
      ['add', '++++ plus'],
      ['context', ''],
    ]);
  });

  it('produces diff hashes that ignore hunk positions but not content', () => {
    const make = (start: number, added: string) =>
      parseUnifiedDiff(
        diff(
          'diff --git a/f b/f',
          `index ${OID_A}..${OID_B} 100644`,
          '--- a/f',
          '+++ b/f',
          `@@ -${start},1 +${start},2 @@`,
          ' x',
          `+${added}`,
        ),
      )[0]!.diffHash;
    expect(make(1, 'y')).toBe(make(40, 'y'));
    expect(make(1, 'y')).not.toBe(make(1, 'z'));
  });
});
