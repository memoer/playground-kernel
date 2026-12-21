import { Injectable } from '@nestjs/common';
import type {
  AnswerQuestion,
  AnswerQuestionInput,
  AnswerQuestionResult,
} from '@/application/port/inbound/answer-question.port.js';
import { QuestionExpiredError } from '@/application/service/agent/collaborators.js';
import {
  InvalidAnswerError,
  QuestionAlreadyAnsweredError,
  QuestionDesk,
  QuestionNotFoundError,
} from '@/application/service/conversation/question-desk.js';

@Injectable()
export class AnswerQuestionHandler implements AnswerQuestion {
  public constructor(private readonly desk: QuestionDesk) {}

  public async execute(input: AnswerQuestionInput): Promise<AnswerQuestionResult> {
    try {
      await this.desk.answer(input.userId, input.conversationId, input.questionId, {
        optionId: input.optionId,
        text: input.text,
      });
      return { status: 'answered' };
    } catch (error) {
      if (error instanceof QuestionNotFoundError) {
        return { status: 'not_found' };
      }
      if (error instanceof InvalidAnswerError) {
        return { status: 'invalid_answer' };
      }
      if (error instanceof QuestionAlreadyAnsweredError) {
        return { status: 'already_answered' };
      }
      if (error instanceof QuestionExpiredError) {
        return { status: 'expired' };
      }
      throw error;
    }
  }
}
