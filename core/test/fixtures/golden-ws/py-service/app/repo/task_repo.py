from sqlalchemy import text


class TaskRepo:
    async def fetch_all(self):
        return text("SELECT * FROM t_task")
