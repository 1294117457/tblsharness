import type { FrameworkProfile } from '../types.js';

/**
 * FastAPI / Starlette / Pydantic / SQLAlchemy 框架增强规则包。
 */
export const fastapiProfile: FrameworkProfile = {
  id: 'fastapi',
  label: 'FastAPI / Python Backend',
  stacks: ['python'],
  priority: 10,
  detector: {
    stacks: ['python'],
    importPrefixes: ['fastapi', 'starlette', 'pydantic', 'sqlalchemy', 'celery'],
  },
  methodAnnotations: [
    { name: 'get', layer: 'entry' },
    { name: 'post', layer: 'entry' },
    { name: 'put', layer: 'entry' },
    { name: 'delete', layer: 'entry' },
    { name: 'patch', layer: 'entry' },
    { name: 'websocket', layer: 'entry' },
    { name: 'api_route', layer: 'entry' },
    { name: 'router.get', layer: 'entry' },
    { name: 'router.post', layer: 'entry' },
    { name: 'router.put', layer: 'entry' },
    { name: 'router.delete', layer: 'entry' },
    { name: 'router.patch', layer: 'entry' },
    { name: 'app.get', layer: 'entry' },
    { name: 'app.post', layer: 'entry' },
    { name: 'app.put', layer: 'entry' },
    { name: 'app.delete', layer: 'entry' },
    { name: 'app.patch', layer: 'entry' },
    { name: 'task', layer: 'entry' },
    { name: 'shared_task', layer: 'entry' },
    { name: 'celery.task', layer: 'entry' },
    { name: 'on_event', layer: 'entry' },
  ],
  dataMarkers: ['BaseModel', 'DeclarativeBase', 'TypedDict', 'dataclass'],
  implicitEntryMarkers: ['task', 'shared_task', 'celery.task', 'on_event'],
  transactionMarkers: ['atomic', 'begin', 'begin_nested'],
  ioLibraries: {
    sqlalchemy: 'storage',
    sqlmodel: 'storage',
    httpx: 'remote',
    aiohttp: 'remote',
    redis: 'cache',
  },
  resources: {
    storage: [
      'AsyncSession',
      'Session',
      'async_sessionmaker',
      'sessionmaker',
      'Engine',
      'AsyncEngine',
    ],
    cache: ['Redis', 'StrictRedis', 'aioredis'],
    remote: ['AsyncClient', 'ClientSession', 'TestClient'],
  },
};
