/**
 * Minimal TypeScript PtcRuntime test double for REAL-composition PTC root tests.
 * @module dsh-memory-lite/tests/fixtures/fake-ptc-runtime
 */

import type { Context } from '@deepseek-ai/cordis'
import { PtcRuntime, type PtcRunRequest, type PtcRunResult, type PtcRunSpec } from '@deepseek-ai/dsh-ptc-runtime'

export const name = 'fake-ptc-runtime'

export class FakePtcRuntime extends PtcRuntime {
  readonly language = 'typescript'
  readonly isolation = 'worker-thread'

  resolve(request: PtcRunRequest): PtcRunSpec {
    return {
      ...request,
      timeoutMs: request.timeoutMs ?? 5000,
    } as PtcRunSpec
  }

  async run(_spec: PtcRunSpec): Promise<PtcRunResult> {
    return {
      outcome: { kind: 'ok' },
      output: [],
      outputTruncated: false,
    } as unknown as PtcRunResult
  }
}

export function apply(ctx: Context): void {
  ctx.plugin(FakePtcRuntime)
}
