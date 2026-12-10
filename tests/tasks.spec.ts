import { describe, expect, it } from 'vitest'
import type { TurnEndReason } from '@deepseek-ai/dsh-session'
import { taskOutcomeFromTurnEnd } from '../src/control/tasks.js'

describe('Harness turn-end to remote task state mapping', () => {
  it('marks successful and max-token turns as completed', () => {
    expect(taskOutcomeFromTurnEnd({ kind: 'completed' } as TurnEndReason)).toEqual({
      status: 'completed',
      terminalReason: 'completed',
    })
    expect(taskOutcomeFromTurnEnd({ kind: 'max-tokens' } as TurnEndReason)).toEqual({
      status: 'completed',
      terminalReason: 'max-tokens',
    })
  })

  it('keeps blocked turns available for a follow-up', () => {
    expect(taskOutcomeFromTurnEnd({ kind: 'blocked' } as TurnEndReason)).toEqual({
      status: 'waiting_input',
      terminalReason: 'blocked',
    })
  })

  it('distinguishes user cancellation from non-user interruption', () => {
    expect(taskOutcomeFromTurnEnd({ kind: 'aborted', reason: { kind: 'user' } } as TurnEndReason)).toEqual({
      status: 'cancelled',
      terminalReason: 'user',
    })
    expect(taskOutcomeFromTurnEnd({ kind: 'aborted', reason: { kind: 'disposed' } } as TurnEndReason)).toEqual({
      status: 'interrupted',
      terminalReason: 'disposed',
    })
  })

  it('does not report failed or crash-interrupted turns as successful', () => {
    expect(taskOutcomeFromTurnEnd({
      kind: 'error',
      error: { code: 'PROVIDER_ERROR', message: 'provider failed' },
    } as TurnEndReason)).toMatchObject({ status: 'failed', terminalReason: 'PROVIDER_ERROR' })
    expect(taskOutcomeFromTurnEnd({ kind: 'interrupted' } as TurnEndReason)).toEqual({
      status: 'interrupted',
      terminalReason: 'interrupted',
    })
  })
})
