import cron, { type ScheduledTask } from 'node-cron';
import { pollApprovedRequests } from '@/lib/scheduler/poller';
import { safeErrorMessage } from '@/lib/security';

const globalForScheduler = globalThis as unknown as {
  __discoseerrCronTask?: ScheduledTask;
};

export function startScheduler(): void {
  if (globalForScheduler.__discoseerrCronTask) {
    return;
  }

  const task = cron.schedule(
    '*/5 * * * *',
    () => {
      void pollApprovedRequests().catch((err) => {
        console.error(
          '[discoseerr] scheduled Lidarr poll error:',
          safeErrorMessage(err, 'Scheduled poll error')
        );
      });
    },
    {
      noOverlap: true,
    }
  );

  globalForScheduler.__discoseerrCronTask = task;
}
