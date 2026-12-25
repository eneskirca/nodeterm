// TEST-ONLY: a `chmod` that parses its operands the way BSD/macOS does, for the real-shell suites.
//
// The stand-in refuses the bad spelling ITSELF instead of asking the host's chmod to. It used to be
// `POSIXLY_CORRECT=1 exec chmod "$@"`, which only GNU coreutils honours: Ubuntu 26.04 ships uutils,
// whose chmod ignores the variable and accepts `chmod 600 -- f`. There every case built on the old
// stand-in passed with the macOS bug present. `remote-atomic-write.test.ts` holds the control case.
import { execFileSync } from 'child_process'
import { chmodSync, writeFileSync } from 'fs'
import path from 'path'

/** Write an executable `chmod` into `binDir`; the caller puts that directory first on PATH.
 *  Everything after the mode is a file operand, so `--` must exist as a file to be accepted. */
export function installBsdChmod(binDir: string): void {
  const real = execFileSync('/bin/sh', ['-c', 'command -v chmod'], { encoding: 'utf8' }).trim()
  const script = [
    '#!/bin/sh',
    'mode=$1',
    'shift',
    'for arg do',
    '  case "$arg" in',
    '    -*)',
    '      if [ ! -e "./$arg" ]; then',
    '        echo "chmod: $arg: No such file or directory" >&2',
    '        exit 1',
    '      fi',
    '      ;;',
    '  esac',
    'done',
    '# GNU chmod still needs this to read an existing `-name` operand as a file.',
    'export POSIXLY_CORRECT=1',
    `exec '${real}' "$mode" "$@"`,
    ''
  ].join('\n')
  writeFileSync(path.join(binDir, 'chmod'), script)
  chmodSync(path.join(binDir, 'chmod'), 0o755)
}
