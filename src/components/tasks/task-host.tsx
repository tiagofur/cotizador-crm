'use client';

import { useEffect, useState } from 'react';
import { useAppStore } from '@/lib/store';
import type { TaskDTO } from '@/lib/tasks';
import { TaskDialog } from '@/components/tasks/task-dialog';
import { SendToCrmDialog } from '@/components/tasks/send-to-crm-dialog';

/**
 * Mounted once at app shell level so any tab (Clientes, Cotizaciones, Dashboard,
 * Tareas, Calendario) can open TaskDialog or SendToCrmDialog without losing context.
 */
export function TaskHost({ enabled }: { enabled: boolean }) {
  const taskModal = useAppStore((s) => s.taskModal);
  const closeTaskModal = useAppStore((s) => s.closeTaskModal);
  const tasksVersion = useAppStore((s) => s.tasksVersion);
  const bumpTasksVersion = useAppStore((s) => s.bumpTasksVersion);
  const navAlerts = useAppStore((s) => s.navAlerts);
  const setNavAlerts = useAppStore((s) => s.setNavAlerts);
  const fetchClients = useAppStore((s) => s.fetchClients);

  const [crmTask, setCrmTask] = useState<TaskDTO | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    fetch('/api/tasks/summary?scope=mine', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d && typeof d.overdue === 'number' && typeof d.today === 'number') {
          setNavAlerts({
            ...useAppStore.getState().navAlerts,
            urgentTasksCount: d.overdue + d.today,
          });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, tasksVersion]);

  void navAlerts;

  if (!enabled) return null;

  return (
    <>
      <TaskDialog
        open={!!taskModal}
        mode={taskModal?.mode ?? 'create'}
        taskId={taskModal?.taskId}
        defaults={taskModal?.defaults}
        onClose={closeTaskModal}
        onSaved={() => bumpTasksVersion()}
        onSendToCrm={(task) => {
          closeTaskModal();
          setCrmTask(task);
        }}
      />
      <SendToCrmDialog
        task={crmTask}
        onClose={() => setCrmTask(null)}
        onSaved={() => {
          bumpTasksVersion();
          void fetchClients();
        }}
      />
    </>
  );
}
