import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

// Exercise the actual handler without a live session or external services.
const source = readFileSync('sallam/src/components/GroupSettingsModal.tsx', 'utf8')
const handler = source.split('  const handleCopyGroupId = async () => {')[1]!.split('\n  const handleSaveProfile')[0]!

function harness(writeText: (value: string) => Promise<void>) {
  const setStatus = vi.fn()
  const copy = new Function('navigator', 'group', 'setIdCopyStatus', `
    return async () => {${handler}
  `)({ clipboard: { writeText } }, { id: '55555555-5555-4555-8555-555555555555' }, setStatus) as () => Promise<void>
  return { copy, setStatus }
}

describe('copy group ID', () => {
  it('copies the full group ID and reports success only after writing', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    const h = harness(writeText)
    await h.copy()
    expect(writeText).toHaveBeenCalledWith('55555555-5555-4555-8555-555555555555')
    expect(h.setStatus).toHaveBeenCalledExactlyOnceWith('copied')
  })

  it('reports failure instead of falsely confirming a blocked clipboard', async () => {
    const h = harness(vi.fn().mockRejectedValue(new Error('Clipboard denied')))
    await h.copy()
    expect(h.setStatus).toHaveBeenCalledExactlyOnceWith('error')
  })
})