import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// A script-only app opens under Rosetta on Apple chips unless its Info.plist
// says otherwise, and `uname -m` then answers x86_64: Rumbo ran as Intel and
// the first PDF took 66-76 s on a clean Mac (2026-12-23).
describe.each(['packaging/Rumbo.app'])('%s', (app) => {
  it('declares Apple chips first', () => {
    const plist = readFileSync(`${app}/Contents/Info.plist`, 'utf8')
    expect(plist).toMatch(
      /<key>LSArchitecturePriority<\/key>\s*<array>\s*<string>arm64<\/string>\s*<string>x86_64<\/string>/,
    )
  })

  it('asks the chip, not the process, which node to run', () => {
    const launcher = readFileSync(`${app}/Contents/MacOS/Rumbo`, 'utf8')
    expect(launcher).toContain('sysctl -n hw.optional.arm64')
    expect(launcher).not.toContain('$(uname -m)')
  })
})
