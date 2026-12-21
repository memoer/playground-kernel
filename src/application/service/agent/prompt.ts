import type { RunContext } from '@/application/service/run/run-context.js';

export const firstMessage = (run: RunContext): string => {
  const marker = /<\/?user_request>/gi;
  return [
    `오늘: ${run.today}`,
    `허락 수준: ${run.texts.level(run.permissionLevel)}`,
    '',
    '<user_request>',
    run.userText.replace(marker, ''),
    '</user_request>',
  ].join('\n');
};
