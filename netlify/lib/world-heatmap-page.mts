// Row 116 (DRAFT, nothing live): Owner-only, zero-external-CDN EN/VI World Heatmap page
// built on top of world-heatmap.mts and worldHeatmapViewModel.mts (counts only, zero raw IPs).

import {
  aggregateWorldHeatmap,
  type HeatmapWindow,
  type HostTelemetrySample,
} from './world-heatmap.mts';
import {
  buildWorldHeatmapViewModel,
  type WorldHeatmapViewModel,
} from './worldHeatmapViewModel.mts';

export type HeatmapLocale = 'en' | 'vi';

function esc(raw: string): string {
  return String(raw ?? '').replace(/[&<>"]/g, (ch) =>
    ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : '&quot;',
  );
}

/** Renders a privacy-preserving, counts-only SVG world heatmap HTML page (EN/VI, no external CDN). */
export function renderWorldHeatmapPageHtml(
  vm: WorldHeatmapViewModel,
  locale: HeatmapLocale = 'en',
): string {
  const isVi = locale === 'vi';
  const title = isVi ? 'Bản đồ nhiệt Thế giới (Chỉ số lượng)' : 'World Heatmap (Counts Only)';
  const footnote = isVi ? vm.privacyFootnoteVi : vm.privacyFootnoteEn;
  const totals = isVi
    ? `Tổng server: <strong>${vm.totalHosts}</strong> · Tổng người chơi: <strong>${vm.totalPlayers}</strong>`
    : `Total hosts: <strong>${vm.totalHosts}</strong> · Total players: <strong>${vm.totalPlayers}</strong>`;

  const windowLinks = vm.availableWindows
    .map((w) => {
      const style = w === vm.window
        ? 'font-weight:700;color:#f8fafc;text-decoration:underline;'
        : 'color:#7dd3fc;text-decoration:none;';
      const aria = w === vm.window ? ' aria-current="page"' : '';
      return `<a href="/console/heatmap?window=${w}&lang=${locale}"${aria} style="${style}">${w}</a>`;
    })
    .join(' · ');

  // Simplified original equirectangular landmass silhouette (no external map assets or third-party data).
  const worldCoastlineSvg = `<g fill="#26354d" stroke="#3b4f6e" stroke-width="1" aria-hidden="true">
    <path d="M90,95 L230,85 L270,130 L245,175 L220,205 L205,240 L185,225 L165,190 L130,175 L95,145 Z"/>
    <path d="M235,260 L295,270 L325,330 L300,400 L275,455 L255,445 L245,380 L225,310 Z"/>
    <path d="M440,105 L535,95 L560,125 L545,165 L505,175 L465,165 L445,140 Z"/>
    <path d="M460,185 L545,185 L585,250 L565,335 L520,395 L485,365 L470,295 L450,235 Z"/>
    <path d="M555,100 L760,90 L860,130 L840,195 L795,225 L750,245 L725,285 L685,265 L645,235 L605,220 L565,175 Z"/>
    <path d="M770,320 L855,315 L890,365 L865,410 L795,405 L765,365 Z"/>
  </g>`;

  const pinsSvg = vm.pins
    .map((p) => {
      const label = esc(isVi ? p.labelVi : p.labelEn);
      return `<g data-bucket="${esc(p.bucketKey)}"><circle cx="${p.x}" cy="${p.y}" r="${p.radius}" fill="${esc(p.colorHex)}" fill-opacity="0.86" stroke="#f8fafc" stroke-width="1.5"><title>${label}: ${p.hostCount} hosts / ${p.playerCount} players</title></circle></g>`;
    })
    .join('');

  const rowsHtml = vm.emptyState
    ? `<p id="heatmap-empty">${esc(isVi ? vm.emptyMessageVi : vm.emptyMessageEn)}</p>`
    : `<table id="heatmap-table" style="width:100%;border-collapse:collapse;margin-top:12px;"><thead><tr><th style="text-align:left;padding:6px;border-bottom:1px solid #334155;">${isVi ? 'Khu vực' : 'Region'}</th><th style="text-align:right;padding:6px;border-bottom:1px solid #334155;">${isVi ? 'Server' : 'Hosts'}</th><th style="text-align:right;padding:6px;border-bottom:1px solid #334155;">${isVi ? 'Người chơi' : 'Players'}</th></tr></thead><tbody>${vm.topRegions
        .map(
          (r) =>
            `<tr><td style="padding:6px;border-bottom:1px solid #1e293b;">${esc(isVi ? r.labelVi : r.labelEn)}</td><td style="text-align:right;padding:6px;border-bottom:1px solid #1e293b;">${r.hostCount}</td><td style="text-align:right;padding:6px;border-bottom:1px solid #1e293b;">${r.playerCount}</td></tr>`,
        )
        .join('')}</tbody></table>`;

  const legend = vm.colorScale
    .map(
      (c) =>
        `<span style="display:inline-flex;align-items:center;gap:4px;margin-right:12px;"><span style="width:10px;height:10px;display:inline-block;background:${esc(c.hex)};border-radius:2px;"></span>${esc(isVi ? c.labelVi : c.labelEn)}</span>`,
    )
    .join('');

  const mapNote = isVi
    ? 'Đường viền lục địa minh hoạ tự vẽ (không dùng dữ liệu bản đồ bên ngoài).'
    : 'Simplified original continent silhouette (no external map assets).';

  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} — HNMO</title></head><body style="margin:0;background:#0f172a;color:#e2e8f0;font-family:system-ui,sans-serif;"><main id="world-heatmap-page" style="max-width:1060px;margin:0 auto;padding:20px;"><header style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;"><h1 style="margin:0;">${esc(title)}</h1><nav style="color:#94a3b8;">${windowLinks} · <a href="/console/heatmap?window=${vm.window}&lang=${isVi ? 'en' : 'vi'}" style="color:#7dd3fc;text-decoration:none;font-weight:600;">${isVi ? 'EN' : 'VI'}</a></nav></header><p style="margin:10px 0;">${totals}</p><svg id="heatmap-svg" viewBox="0 0 1000 500" width="100%" role="img" aria-label="${esc(title)}" style="background:#132033;border:1px solid #334155;border-radius:8px;">${worldCoastlineSvg}${pinsSvg}</svg><div style="margin-top:10px;font-size:13px;">${legend}</div>${rowsHtml}<footer style="margin-top:16px;font-size:12px;color:#94a3b8;" id="heatmap-privacy-note">${esc(footnote)} · ${esc(mapNote)}</footer></main></body></html>`;
}

export interface HeatmapPageDeps {
  isOwnerVerified?: (req: Request) => Promise<boolean>;
  loadSamples?: () => Promise<readonly HostTelemetrySample[]>;
  nowMs?: number;
}

/** Handles GET /console/heatmap fail-closed (owner-only, 403 otherwise, counts only). */
export async function handleWorldHeatmapPageRequest(
  req: Request,
  deps: HeatmapPageDeps = {},
): Promise<Response> {
  if (req.method !== 'GET') {
    return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET' } });
  }

  const verified = deps.isOwnerVerified ? await deps.isOwnerVerified(req) : false;
  if (!verified) {
    return new Response(JSON.stringify({ error: 'owner_only' }), {
      status: 403,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  const url = new URL(req.url);
  const window: HeatmapWindow = url.searchParams.get('window') === '7d' ? '7d' : '48h';
  const locale: HeatmapLocale = url.searchParams.get('lang') === 'vi' ? 'vi' : 'en';
  const samples = deps.loadSamples ? await deps.loadSamples() : [];
  const report = aggregateWorldHeatmap(samples, { window, nowMs: deps.nowMs });
  const vm = buildWorldHeatmapViewModel(report);

  return new Response(renderWorldHeatmapPageHtml(vm, locale), {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
