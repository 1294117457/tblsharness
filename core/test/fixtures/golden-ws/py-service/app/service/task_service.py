from app.repo.task_repo import TaskRepo
from app.models.task import TaskSchema


class TaskService:
    def __init__(self, repo: TaskRepo):
        self.repo = repo

    async def list_all(self) -> list[TaskSchema]:
        return await self.repo.fetch_all()


def get_task_service() -> TaskService:
    return TaskService(TaskRepo())
