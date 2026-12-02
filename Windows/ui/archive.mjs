import { button, node } from './elements.mjs';

const archivedDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export async function renderArchive(container, api, onRestored, onError) {
  try {
    const tasks = await api.archivedTasks();
    const counts = new Map();
    const rows = tasks.map(task => {
      const row = node('div', 'rate-source');
      const info = node('div', 'reading');
      const name = task.title.toLowerCase();
      const instance = (counts.get(name) || 0) + 1;
      counts.set(name, instance);
      info.append(node('span', 'task-name', instance === 1 ? task.title : instance + '. ' + task.title),
        node('span', 'explanation', task.kind + ' · ' + archivedDate.format(task.archivedAt)));
      const restore = button('Restore', 'secondary', async () => {
        restore.disabled = true;
        try {
          await api.restoreTask(task.id);
          await onRestored(task.id);
        } catch (error) { onError(error); }
        finally { restore.disabled = false; }
      });
      restore.setAttribute('aria-label', 'Restore ' + info.firstChild.textContent);
      row.append(info, restore);
      return row;
    });
    container.replaceChildren(...(rows.length ? rows : [node('p', 'explanation', 'No archived tasks.')]));
  } catch (error) { onError(error); }
}
