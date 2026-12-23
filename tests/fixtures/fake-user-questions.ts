/**
 * Test double for the host `userQuestions` service: always picks the first option.
 * @module dsh-memory-lite/tests/fixtures/fake-user-questions
 */

import { Context, Service } from '@deepseek-ai/cordis'

export default class FakeUserQuestions extends Service {
  constructor(ctx: Context) {
    super(ctx, 'userQuestions')
  }

  async ask(request: { questions: { id: string; options: { label: string }[] }[] }): Promise<unknown> {
    return { answers: request.questions.map(q => ({ id: q.id, selected: [q.options[0]!.label] })) }
  }
}
