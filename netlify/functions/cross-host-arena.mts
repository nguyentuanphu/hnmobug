// HUB-110-CROSS-HOST-WEEKLY (DRAFT): /api/cross-host-arena & /api/cross-host-arena/weekly.
import { handleCrossHostWeeklyRequest } from '../lib/cross-host-weekly.mts';
import { hub } from '../lib/hub.mts';

export default async (req: Request): Promise<Response> => handleCrossHostWeeklyRequest(req, hub(), new Date());

export const config = { path: ['/api/cross-host-arena', '/api/cross-host-arena/weekly'] };
