import { fetchTasks } from '../api/tasks';

export function TaskPage() {
  void fetchTasks();
  return <main>Tasks</main>;
}
