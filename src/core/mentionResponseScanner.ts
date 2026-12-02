import { acceptsGroupMessage } from "./groupCollaboration.ts";
import { formatMentionResponseReminder, type MentionResponseStore } from "./mentionResponseTracker.ts";
import { withProjectMutation } from "./projectMutationQueue.ts";
import type { GroupNotifier, TableStore } from "./types.ts";

export async function scanMentionResponses(deps: {
  waits: MentionResponseStore;
  projects: TableStore;
  notifier: GroupNotifier;
  timeoutHours: number;
  chatId?: string;
  clock?: () => Date;
  onError?: (error: unknown) => void;
}): Promise<{ reminders: number; failures: number }> {
  const clock = deps.clock || (() => new Date());
  let reminders = 0, failures = 0;
  for (const record of await deps.waits.listDue(clock())) {
    if (deps.chatId && record.chatId !== deps.chatId) continue;
    try {
      await withProjectMutation(`group:${record.chatId}`, async () => {
        if (!await deps.waits.getDue(record.id, clock())) return;
        const project = await deps.projects.getProjectByChatId(record.chatId);
        if (!acceptsGroupMessage(project, record.mentionedAt) || project?.consoleRemindersPaused) return;
        if (project && Date.parse(record.mentionedAt) < Date.parse(project.createdAt)) return;
        await deps.notifier.sendGroupMessage(record.chatId,
          formatMentionResponseReminder(record, deps.timeoutHours), [record.targetId]);
        await deps.waits.markReminded(record.id, clock().toISOString());
        reminders += 1;
      });
    } catch (error) { failures += 1; deps.onError?.(error); }
  }
  return { reminders, failures };
}
