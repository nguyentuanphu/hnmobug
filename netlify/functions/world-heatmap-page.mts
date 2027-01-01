// Row 116 (DRAFT, nothing live): owner-only world heatmap route (fail-closed until owner auth wired).
import { handleWorldHeatmapPageRequest } from '../lib/world-heatmap-page.mts';

export default async (req: Request): Promise<Response> =>
  handleWorldHeatmapPageRequest(req, {
    isOwnerVerified: async () => false, // Fail-closed draft until live owner session is enabled.
  });

export const config = {
  path: ['/console/heatmap'],
};
