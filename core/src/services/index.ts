import { WorkspaceService } from './workspaceService.js';
import { DatabaseService } from './databaseService.js';
import { ScanService } from './scanService.js';
import { ClassificationService } from './classificationService.js';
import { PlanningService } from './planningService.js';
import { ViewService } from './viewService.js';
import type { ServiceContext } from './types.js';

export type {
  CheckOptions,
  ContextOptions,
  ScanOptions,
  SearchHit,
  ServiceContext,
  StatusSummary,
} from './types.js';
export { WorkspaceService } from './workspaceService.js';
export { DatabaseService } from './databaseService.js';
export { ScanService } from './scanService.js';
export { ClassificationService } from './classificationService.js';
export { PlanningService } from './planningService.js';
export { ViewService } from './viewService.js';

export interface CodialServices {
  readonly workspace: WorkspaceService;
  readonly database: DatabaseService;
  readonly scan: ScanService;
  readonly classification: ClassificationService;
  readonly planning: PlanningService;
  readonly view: ViewService;
}

export function createServices(ctx: ServiceContext): CodialServices {
  const workspace = new WorkspaceService(ctx);
  const database = new DatabaseService(ctx, workspace);
  const scan = new ScanService(ctx, workspace, database);
  const classification = new ClassificationService(ctx, scan);
  const planning = new PlanningService(ctx);
  const view = new ViewService(ctx, workspace, database);
  return { workspace, database, scan, classification, planning, view };
}
