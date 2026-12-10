import { describe, expect, it } from 'vitest'
import type { TurnEndReason } from '@deepseek-ai/dsh-session'
import { projectTaskLogEvent, taskOutcomeFromTurnEnd } from '../src/control/tasks.js'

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

describe('task log projection', () => {
  it('redacts common credential formats and omits tool arguments', () => {
    const event = {
      seq: 7,
      time: 1_765_000_000_000,
      type: 'assistant/message',
      data: {
        turn: 1,
        step: 1,
        message: {
          content: [{
            type: 'text',
            text: 'Authorization: Bearer bearer-value-for-test and api_key=fake-secret-value',
          }],
        },
      },
    } as unknown as import('@deepseek-ai/dsh-session').SessionEvent
    const projected = projectTaskLogEvent(event)
    expect(projected.summary).toContain('[REDACTED]')
    expect(projected.summary).not.toContain('bearer-value-for-test')
    expect(projected.summary).not.toContain('fake-secret-value')
  })

  it('projects tool calls without including raw arguments', () => {
    const event = {
      seq: 8,
      time: 1_765_000_000_001,
      type: 'tool/call',
      data: { turn: 1, step: 2, callId: 'call-1', name: 'bash', arguments: '{"command":"cat .env"}' },
    } as unknown as import('@deepseek-ai/dsh-session').SessionEvent
    expect(projectTaskLogEvent(event).summary).toBe('Tool call: bash')
  })
})
