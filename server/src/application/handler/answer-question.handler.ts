import { Injectable } from '@nestjs/common';
import type {
  AnswerQuestion,
  AnswerQuestionInput,
  AnswerQuestionResult,
} from '@/application/port/inbound/answer-question.port.js';
import { QuestionExpiredError } from '@/application/service/agent/collaborators.js';
import { InvalidAnswerError } from '@/application/service/conversation/invalid-answer-error.js';
import { QuestionAlreadyAnsweredError } from '@/application/service/conversation/question-already-answered-error.js';
import { QuestionDesk } from '@/application/service/conversation/question-desk.js';
import { QuestionNotFoundError } from '@/application/service/conversation/question-not-found-error.js';

@Injectable()
export class AnswerQuestionHandler implements AnswerQuestion {
  public constructor(private readonly desk: QuestionDesk) {}

  public async handle(input: AnswerQuestionInput): Promise<AnswerQuestionResult> {
    try {
      await this.desk.answer(input.userId, input.conversationId, input.questionId, {
        optionId: input.optionId,
        text: input.text,
      });
      return { status: 'answered' };
    } catch (error) {
      if (error instanceof QuestionNotFoundError) {
        return { status: 'not_found' };
      } else if (error instanceof InvalidAnswerError) {
        return { status: 'invalid_answer' };
      } else if (error instanceof QuestionAlreadyAnsweredError) {
        return { status: 'already_answered' };
      } else if (error instanceof QuestionExpiredError) {
        return { status: 'expired' };
      } else {
        throw error;
      }
    }
  }
}
