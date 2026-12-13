/**
 * Minimal in-memory `sessionData` service fixture for 0.3.0-rc.1 boot tests
 * (`@deepseek-ai/dsh-session-projection` injects `sessionData`, which in turn
 * unblocks `dsh-system-prompt`, `dsh-tools`, and `dsh-agent`).
 * @module dsh-memory-lite/tests/fixtures/fake-session-data
 */

import type { Context } from '@deepseek-ai/cordis'
import { checkSessionLog, SessionLogOffset, type SessionHeader, type SessionId } from '@deepseek-ai/dsh-session'
import {
  ArraySessionData,
  SessionDataService,
  type ReadonlySessionData,
  type SessionData,
  type SessionDataCreateOptions,
  type SessionDataReadOptions,
  type SessionDataWriteOptions,
} from '@deepseek-ai/dsh-session-data'

export const name = 'fake-session-data'

export class FakeSessionDataService extends SessionDataService {
  private readonly store = new Map<SessionId, ArraySessionData>()

  protected async createData(header: SessionHeader, options: SessionDataCreateOptions): Promise<SessionData> {
    const checked = checkSessionLog(
      header.id,
      header,
      options.seed,
      options.inheritedEventCount,
      'snapshot',
    )
    const data = new ArraySessionData(checked, this)
    this.store.set(header.id, data)
    return data
  }

  async open(id: SessionId, options: SessionDataWriteOptions): Promise<SessionData>
  async open(id: SessionId, options: SessionDataReadOptions): Promise<ReadonlySessionData>
  async open(id: SessionId, options: SessionDataWriteOptions | SessionDataReadOptions): Promise<SessionData | ReadonlySessionData> {
    this.assertLive(id)
    const found = this.store.get(id)
    if (found === undefined) {
      throw new Error(`fake-session-data: session "${id}" not found`)
    }
    return options.mode === 'read' ? found.readonlyView() : found
  }
}

export function apply(ctx: Context): void {
  ctx.plugin(FakeSessionDataService)
}

export { SessionLogOffset }
