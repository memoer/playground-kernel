import { Injectable } from '@nestjs/common';
import type {
  GetQuestionLink,
  GetQuestionLinkInput,
  GetQuestionLinkResult,
} from '@/application/port/inbound/get-question-link.port.js';
import { QuestionDesk } from '@/application/service/conversation/question-desk.js';
import { QuestionNotFoundError } from '@/application/service/conversation/question-not-found-error.js';

@Injectable()
export class GetQuestionLinkHandler implements GetQuestionLink {
  public constructor(private readonly desk: QuestionDesk) {}

  public async handle(input: GetQuestionLinkInput): Promise<GetQuestionLinkResult> {
    try {
      const link = await this.desk.link(input.userId, input.conversationId, input.questionId);
      return { status: 'found', url: link.url, expiresAt: link.expiresAt };
    } catch (error) {
      if (error instanceof QuestionNotFoundError) {
        return { status: 'not_found' };
      }
      throw error;
    }
  }
}
