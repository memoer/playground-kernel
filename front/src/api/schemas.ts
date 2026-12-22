import { z } from 'zod';

const optionSchema = z.object({
  id: z.string(),
  label: z.string(),
  recommended: z.boolean().optional(),
});

const questionSchema = z.object({
  id: z.string(),
  kind: z.string(),
  text: z.string(),
  options: z.array(optionSchema),
  allowsText: z.boolean(),
  hasLink: z.boolean(),
});

const stepPayload = z.object({ text: z.string() });

const knownEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('user_message'), payload: z.object({ text: z.string() }) }),
  z.object({ type: z.literal('run_started'), payload: z.object({ runId: z.string() }) }),
  z.object({ type: z.literal('step'), payload: stepPayload }),
  z.object({ type: z.literal('notice'), payload: stepPayload }),
  z.object({
    type: z.literal('image'),
    payload: z.object({ imageId: z.string(), caption: z.string().optional() }),
  }),
  z.object({ type: z.literal('question_asked'), payload: z.object({ question: questionSchema }) }),
  z.object({
    type: z.literal('question_closed'),
    payload: z.object({
      questionId: z.string(),
      status: z.enum(['answered', 'expired', 'cancelled']),
      optionId: z.string().optional(),
      text: z.string().optional(),
    }),
  }),
  z.object({ type: z.literal('run_ended'), payload: z.object({ answer: z.string() }) }),
]);

export const eventsResponseSchema = z.object({
  events: z.array(z.object({ seq: z.number(), type: z.string(), payload: z.unknown() })),
});

export const meSchema = z.object({ displayName: z.string(), permissionLevel: z.string() });
export const permissionSchema = z.object({ permissionLevel: z.string() });
export const conversationSchema = z.object({ activeRunId: z.string().nullable() });
export const createdConversationSchema = z.object({ conversationId: z.string() });
export const linkSchema = z.object({ url: z.string() });
export const errorBodySchema = z.object({ code: z.string().optional(), message: z.string().optional() });
export const busyBodySchema = z.object({ activeConversationId: z.string().optional() });

export const permissionLevels = ['ask_every_time', 'ask_before_changes', 'allow_all'] as const;

export type PermissionLevel = (typeof permissionLevels)[number];
export type Question = z.infer<typeof questionSchema>;
export type Option = Question['options'][number];
export type KnownEvent = z.infer<typeof knownEventSchema>;

export function parseKnownEvent(event: { type: string; payload: unknown }): KnownEvent | null {
  const parsed = knownEventSchema.safeParse(event);
  return parsed.success ? parsed.data : null;
}
