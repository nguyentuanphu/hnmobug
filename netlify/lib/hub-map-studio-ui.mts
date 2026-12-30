// MS-AD-01..02: Hub-Hosted HNMO Map Studio UI & 5 Custom Modules Editors (EN + VI, ALL DEFAULT OFF).
// Anti-cloning: authoring UI lives 100% on Hub (hnmobug / hnmo.au), gated by Google login + Referral Tier 2/3 + Hub toggle.

export type MapStudioLocale = 'en' | 'vi';

export type MapPresetId =
  | 'lorencia-fire-pit'
  | 'devias-center-arena'
  | 'noria-pk-plaza'
  | 'restore-original';

export type TileBrushFlag = 'safezone' | 'pk_free' | 'wall_blocked' | 'restore_vanilla';
export type ObjectOpKind = 'hide' | 'swap' | 'place';

export interface MapStudioPresetSpec {
  presetId: MapPresetId;
  mapId: number | null;
  titleEn: string;
  titleVi: string;
  summaryEn: string;
  summaryVi: string;
}

export const MAP_STUDIO_1CLICK_PRESETS: readonly MapStudioPresetSpec[] = [
  {
    presetId: 'lorencia-fire-pit',
    mapId: 0,
    titleEn: 'Lorencia Fire Pit',
    titleVi: 'Chảo lửa Lorencia',
    summaryEn: 'Clears center fountain, places arena fire ring + torches, PK-free interior.',
    summaryVi: 'Ẩn đài phun nước giữa, đặt vòng lửa & đuốc đấu trường, vùng PK-free bên trong.',
  },
  {
    presetId: 'devias-center-arena',
    mapId: 2,
    titleEn: 'Devias Center Arena',
    titleVi: 'Đấu trường trung tâm Devias',
    summaryEn: 'Clears central props, places snow-torch perimeter posts, center PK-free court.',
    summaryVi: 'Dọn vật cản giữa thành, đặt đuốc tuyết viền sân đấu trung tâm PK-free.',
  },
  {
    presetId: 'noria-pk-plaza',
    mapId: 3,
    titleEn: 'Noria PK Plaza',
    titleVi: 'Quảng trường PK Noria',
    summaryEn: 'Perimeter combat ring markers while preserving NPC safezone ring.',
    summaryVi: 'Đánh dấu vòng chiến đấu quảng trường nhưng vẫn giữ vòng an toàn quanh NPC.',
  },
  {
    presetId: 'restore-original',
    mapId: null,
    titleEn: 'Restore Original',
    titleVi: 'Khôi phục bản gốc',
    summaryEn: 'Publishes signed empty override restoring 100% vanilla map layout.',
    summaryVi: 'Xuất bản gói trống có chữ ký để khôi phục 100% bản đồ gốc.',
  },
] as const;

export type CustomModuleId =
  | 'custom:titles-and-crest-glow'
  | 'custom:shader-tint-reskin'
  | 'custom:monster-invasion-builder'
  | 'custom:map-weather-festival'
  | 'custom:rank-badge-and-rings';

export interface CustomModuleEditorSpec {
  moduleId: CustomModuleId;
  defaultOff: true;
  maxBytesLabel: string;
  titleEn: string;
  titleVi: string;
  guardrailEn: string;
  guardrailVi: string;
}

export const FIVE_CUSTOM_MODULE_EDITORS: readonly CustomModuleEditorSpec[] = [
  {
    moduleId: 'custom:titles-and-crest-glow',
    defaultOff: true,
    maxBytesLabel: '<= 5 KB',
    titleEn: '1. Custom Titles & Guild Crest Glow',
    titleVi: '1. Danh hiệu Tùy chỉnh & Phát sáng Huy hiệu Guild',
    guardrailEn: '1..24 chars, zero HTML/BiDi/GitHub, zero stat bonus.',
    guardrailVi: '1..24 ký tự, không HTML/BiDi/GitHub, không cộng chỉ số.',
  },
  {
    moduleId: 'custom:shader-tint-reskin',
    defaultOff: true,
    maxBytesLabel: '< 5 KB',
    titleEn: '2. Shader-Tint Item & Wing Reskin',
    titleVi: '2. Đổi màu Shader Vật phẩm & Cánh',
    guardrailEn: 'Pure tint config; preserves real stats & never mutates DB item bytes.',
    guardrailVi: 'Chỉ chỉnh màu shader; giữ nguyên chỉ số & không sửa dữ liệu item.',
  },
  {
    moduleId: 'custom:monster-invasion-builder',
    defaultOff: true,
    maxBytesLabel: '<= 16 KB',
    titleEn: '3. Custom Monster & Invasion Builder',
    titleVi: '3. Trình tạo Quái & Sự kiện Xâm lăng',
    guardrailEn: 'Scale 1.0..2.0, HP 0.5..20x, max 30/wave, server-authoritative.',
    guardrailVi: 'Tỉ lệ 1.0..2.0, HP 0.5..20x, tối đa 30/đợt, máy chủ kiểm soát.',
  },
  {
    moduleId: 'custom:map-weather-festival',
    defaultOff: true,
    maxBytesLabel: '<= 5 KB',
    titleEn: '4. Map Weather & Festival Mode',
    titleVi: '4. Thời tiết Bản đồ & Chế độ Lễ hội',
    guardrailEn: 'Snow, rain, sunset, night, festival lanterns; auto-reverts after endUtc.',
    guardrailVi: 'Tuyết, mưa, hoàng hôn, đêm, đèn lồng; tự khôi phục sau endUtc.',
  },
  {
    moduleId: 'custom:rank-badge-and-rings',
    defaultOff: true,
    maxBytesLabel: '<= 5 KB',
    titleEn: '5. Rank Badge (PvM) & Fun Transform Rings',
    titleVi: '5. Quân hàm PvM & Nhẫn Biến hình Vui',
    guardrailEn: 'PvP bonus strictly 0% in PK, Duel, Castle Siege & Cross-Host Arena.',
    guardrailVi: 'Thưởng PvP luôn 0% trong PK, Đấu tay đôi, Công thành & Liên Host.',
  },
] as const;

export interface HubMapStudioUiState {
  googleAuthenticated: boolean;
  mapStudioEnabled: boolean; // Global Hub switch DEFAULT OFF
  customModulesEnabled?: Partial<Record<CustomModuleId, boolean>>; // ALL DEFAULT OFF
  referralTier: 0 | 1 | 2 | 3 | 4;
  qualifiedHostsCount: number;
  selectedMapId?: number;
  selectedBrushFlag?: TileBrushFlag;
  selectedObjectOp?: ObjectOpKind;
}

export const DEFAULT_HUB_MAP_STUDIO_UI_STATE: HubMapStudioUiState = {
  googleAuthenticated: false,
  mapStudioEnabled: false,
  customModulesEnabled: {},
  referralTier: 0,
  qualifiedHostsCount: 0,
} as const;

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderHubMapStudioAndCustomModulesUi(
  state: HubMapStudioUiState | null | undefined = DEFAULT_HUB_MAP_STUDIO_UI_STATE,
  locale: MapStudioLocale = 'en',
): string {
  if (!state || state.mapStudioEnabled !== true) {
    return '';
  }

  if (!state.googleAuthenticated) {
    const signInMsg =
      locale === 'vi'
        ? 'Vui lòng đăng nhập Google đã xác minh để mở HNMO Map Studio.'
        : 'Please sign in with a verified Google account to access HNMO Map Studio.';
    return `<section class="hnmo-map-studio-locked" lang="${locale}" data-gate-reason="auth_required"><p>${escapeHtml(signInMsg)}</p></section>`;
  }

  const tier2Unlocked = state.referralTier >= 2;
  const tier3Unlocked = state.referralTier >= 3;

  const studioHeading =
    locale === 'vi'
      ? 'HNMO Map Studio (Chảo lửa & Swap Object · Giới thiệu Bậc 2)'
      : 'HNMO Map Studio (256x256 Brush & EncTerrain*.obj · Referral Tier 2)';

  const studioBody = !tier2Unlocked
    ? `<p class="hnmo-tier-locked" data-required-tier="2">${escapeHtml(
        locale === 'vi'
          ? `Cần Referral Bậc 2 (3 host đủ điều kiện) để mở khóa Map Studio. Hiện tại: ${state.qualifiedHostsCount}/3.`
          : `Requires Referral Tier 2 (3 qualified hosts) to unlock Map Studio. Current progress: ${state.qualifiedHostsCount}/3.`,
      )}</p>`
    : (() => {
        const presetsHtml = MAP_STUDIO_1CLICK_PRESETS.map((p) => {
          const title = escapeHtml(locale === 'vi' ? p.titleVi : p.titleEn);
          const summary = escapeHtml(locale === 'vi' ? p.summaryVi : p.summaryEn);
          return `<button type="button" class="hnmo-map-preset-btn" data-preset-id="${p.presetId}" style="min-height:44px;min-width:44px"><strong>${title}</strong><small>${summary}</small></button>`;
        }).join('');

        const brushFlags: TileBrushFlag[] = ['safezone', 'pk_free', 'wall_blocked', 'restore_vanilla'];
        const brushHtml = brushFlags
          .map(
            (flag) =>
              `<button type="button" data-brush-flag="${flag}" aria-pressed="${state.selectedBrushFlag === flag ? 'true' : 'false'}" style="min-height:44px;min-width:44px">${escapeHtml(flag)}</button>`,
          )
          .join('');

        const objOps: ObjectOpKind[] = ['hide', 'swap', 'place'];
        const objHtml = objOps
          .map(
            (op) =>
              `<button type="button" data-obj-op="${op}" aria-pressed="${state.selectedObjectOp === op ? 'true' : 'false'}" style="min-height:44px;min-width:44px">${escapeHtml(op)}</button>`,
          )
          .join('');

        const signBtnLabel =
          locale === 'vi'
            ? 'Ký Ed25519 & Xuất bản map-override.json (< 32 KB)'
            : 'Sign Ed25519 & Publish map-override.json (< 32 KB)';

        return `<div class="hnmo-map-studio-workspace" data-domain="HNMO-MAP-OVERRIDE-V1">
          <div class="hnmo-map-presets" role="group" aria-label="${escapeHtml(locale === 'vi' ? 'Preset Bản đồ 1-Click' : '1-Click Map Presets')}">${presetsHtml}</div>
          <div class="hnmo-tile-brush" data-grid="256x256"><h4>${escapeHtml(locale === 'vi' ? 'Cọ vẽ Ô 256x256 (Terrain*.att)' : '256x256 Tile Attribute Brush (Terrain*.att)')}</h4>${brushHtml}</div>
          <div class="hnmo-obj-inspector" data-max-ops="128"><h4>${escapeHtml(locale === 'vi' ? 'Trình kiểm tra Vật thể EncTerrain*.obj' : 'EncTerrain*.obj Inspector (hide / swap / place)')}</h4>${objHtml}</div>
          <button type="button" class="button primary" data-action="sign-publish-map-override" style="min-height:44px">${escapeHtml(signBtnLabel)}</button>
        </div>`;
      })();

  const modulesHeading =
    locale === 'vi'
      ? '5 Trình chỉnh sửa Module Tùy chỉnh (Giới thiệu Bậc 3)'
      : '5 Custom Modules Editors (Referral Tier 3)';

  const modulesBody = !tier3Unlocked
    ? `<p class="hnmo-tier-locked" data-required-tier="3">${escapeHtml(
        locale === 'vi'
          ? `Cần Referral Bậc 3 (5 host đủ điều kiện) để mở khóa 5 Module Tùy chỉnh. Hiện tại: ${state.qualifiedHostsCount}/5.`
          : `Requires Referral Tier 3 (5 qualified hosts) to unlock the 5 Custom Modules. Current progress: ${state.qualifiedHostsCount}/5.`,
      )}</p>`
    : `<div class="hnmo-custom-modules-grid" data-domain="HNMO-CUSTOM-PACK-V1">${FIVE_CUSTOM_MODULE_EDITORS.map((m) => {
        const isOn = state.customModulesEnabled?.[m.moduleId] === true;
        const title = escapeHtml(locale === 'vi' ? m.titleVi : m.titleEn);
        const guardrail = escapeHtml(locale === 'vi' ? m.guardrailVi : m.guardrailEn);
        return `<article class="hnmo-custom-module-editor" data-module-id="${m.moduleId}" data-enabled="${isOn ? 'true' : 'false'}" data-default-off="true"><header><h4>${title}</h4><span>${escapeHtml(m.maxBytesLabel)}</span></header><p>${guardrail}</p></article>`;
      }).join('')}</div>`;

  return `<section class="hnmo-map-studio-and-customs" lang="${locale}" aria-label="${escapeHtml(studioHeading)}"><div class="hnmo-studio-panel"><h2>${escapeHtml(studioHeading)}</h2>${studioBody}</div><div class="hnmo-custom-modules-panel"><h2>${escapeHtml(modulesHeading)}</h2>${modulesBody}</div></section>`;
}
