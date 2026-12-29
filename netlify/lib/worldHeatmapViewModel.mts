// Zero-external-CDN Hub Console World Heatmap view-model & SVG coarse-bucket projection.
import type { HeatmapWindow, WorldHeatmapReport } from './world-heatmap.mts';

export type ColorScaleLevel = 0 | 1 | 2 | 3 | 4;

export interface SvgRegionPin {
  bucketKey: string;
  countryCode: string;
  labelEn: string;
  labelVi: string;
  x: number;
  y: number;
  radius: number;
  colorLevel: ColorScaleLevel;
  colorHex: string;
  hostCount: number;
  playerCount: number;
}

export interface WorldHeatmapViewModel {
  window: HeatmapWindow;
  availableWindows: readonly HeatmapWindow[];
  privacyFootnoteEn: 'No raw IPs stored';
  privacyFootnoteVi: string;
  emptyState: boolean;
  emptyMessageEn: string;
  emptyMessageVi: string;
  totalHosts: number;
  totalPlayers: number;
  colorScale: readonly { level: ColorScaleLevel; hex: string; labelEn: string; labelVi: string }[];
  pins: SvgRegionPin[];
  topRegions: SvgRegionPin[];
}

export const HEATMAP_COLOR_SCALE: readonly {
  level: ColorScaleLevel;
  hex: string;
  labelEn: string;
  labelVi: string;
}[] = [
  { level: 0, hex: '#E5E7EB', labelEn: 'No activity', labelVi: 'Không hoạt động' },
  { level: 1, hex: '#93C5FD', labelEn: 'Low', labelVi: 'Thấp' },
  { level: 2, hex: '#3B82F6', labelEn: 'Moderate', labelVi: 'Trung bình' },
  { level: 3, hex: '#F59E0B', labelEn: 'High', labelVi: 'Cao' },
  { level: 4, hex: '#DC2626', labelEn: 'Peak', labelVi: 'Rất cao' },
] as const;

// Coarse 1000x500 SVG equirectangular bucket centers (no exact host coordinates).
const COUNTRY_SVG_CENTROIDS: Readonly<Record<string, { x: number; y: number }>> = {
  US: { x: 225, y: 185 },
  CA: { x: 220, y: 135 },
  BR: { x: 345, y: 310 },
  GB: { x: 485, y: 145 },
  DE: { x: 525, y: 150 },
  FR: { x: 500, y: 162 },
  VN: { x: 785, y: 245 },
  SG: { x: 778, y: 278 },
  JP: { x: 865, y: 185 },
  KR: { x: 835, y: 182 },
  AU: { x: 860, y: 355 },
  NZ: { x: 935, y: 385 },
  ZZ: { x: 500, y: 460 },
};

export function mapIntensityToColorLevel(intensity: number): ColorScaleLevel {
  if (!Number.isFinite(intensity) || intensity <= 0) return 0;
  if (intensity < 0.25) return 1;
  if (intensity < 0.5) return 2;
  if (intensity < 0.75) return 3;
  return 4;
}

export function projectCountryBucketToSvg(countryCode: string): { x: number; y: number } {
  return COUNTRY_SVG_CENTROIDS[countryCode.toUpperCase()] ?? COUNTRY_SVG_CENTROIDS.ZZ;
}

/** Builds a zero-external-CDN SVG view-model for the Hub Console World Heatmap tab. */
export function buildWorldHeatmapViewModel(report: WorldHeatmapReport): WorldHeatmapViewModel {
  const pins: SvgRegionPin[] = report.buckets.map((b) => {
    const coords = projectCountryBucketToSvg(b.countryCode);
    const level = mapIntensityToColorLevel(b.intensity);
    return {
      bucketKey: b.bucketKey,
      countryCode: b.countryCode,
      labelEn: b.labelEn,
      labelVi: b.labelVi,
      x: coords.x,
      y: coords.y,
      radius: 6 + level * 3,
      colorLevel: level,
      colorHex: HEATMAP_COLOR_SCALE[level].hex,
      hostCount: b.hostCount,
      playerCount: b.playerCount,
    };
  });

  const topRegions = [...pins]
    .sort((a, b) => b.playerCount - a.playerCount || b.hostCount - a.hostCount || a.bucketKey.localeCompare(b.bucketKey))
    .slice(0, 10);

  return {
    window: report.window,
    availableWindows: ['48h', '7d'],
    privacyFootnoteEn: 'No raw IPs stored',
    privacyFootnoteVi: 'Không lưu IP thô',
    emptyState: pins.length === 0,
    emptyMessageEn: 'No coarse region telemetry in this window.',
    emptyMessageVi: 'Chưa có dữ liệu khu vực trong khoảng thời gian này.',
    totalHosts: report.totalHosts,
    totalPlayers: report.totalPlayers,
    colorScale: HEATMAP_COLOR_SCALE,
    pins,
    topRegions,
  };
}
