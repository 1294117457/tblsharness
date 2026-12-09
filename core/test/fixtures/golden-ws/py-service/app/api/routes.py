from fastapi import APIRouter, Depends
from app.service.task_service import TaskService, get_task_service

router = APIRouter(prefix="/api/py/tasks")


@router.get("")
async def list_tasks(svc: TaskService = Depends(get_task_service)):
    return await svc.list_all()
