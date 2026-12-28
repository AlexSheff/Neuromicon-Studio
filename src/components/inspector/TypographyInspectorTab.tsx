import { Palette } from 'lucide-react';
import { tFor } from '../../i18n';
import {
  Language,
  StudioConfig,
  TextAlignMode,
  TextAnimationId,
  TextBackdropMode,
  TextPlacement,
} from '../../types/studio';
import { COLOR_SCHEMES, FONT_OPTIONS } from '../../utils/presets';
import { hexToHueDeg, hexToHsv, hsvToHex } from '../../utils/proceduralShaders';

const TEXT_ANIMS: TextAnimationId[] = [
  'fade_rise',
  'beat_pop',
  'typewriter',
  'chromatic_shift',
  'kerning_breathe',
  'static',
];

interface TypographyInspectorTabProps {
  lang: Language;
  t: ReturnType<typeof tFor>;
  config: StudioConfig;
  onUpdateConfig: (patch: Partial<StudioConfig>) => void;
}

export function TypographyInspectorTab({
  lang,
  t,
  config,
  onUpdateConfig,
}: TypographyInspectorTabProps) {
  return (
          <>
            <label className="flex items-center justify-between text-xs font-semibold text-gray-100 cursor-pointer pb-1 border-b border-[#262B38]">
              <span>{t.showTextToggle}</span>
              <input
                type="checkbox"
                checked={config.showText}
                onChange={(e) => onUpdateConfig({ showText: e.target.checked })}
                className="accent-amber-500 w-4 h-4 rounded cursor-pointer"
              />
            </label>

            <div className="space-y-2.5">
              <label className="block space-y-1">
                <span className="text-[11px] text-gray-400 block">{t.trackTitleLabel}</span>
                <input
                  type="text"
                  value={config.titleText}
                  onChange={(e) => onUpdateConfig({ titleText: e.target.value })}
                  className="w-full rounded-md bg-[#141821] border border-[#262B38] px-3 py-1.5 text-xs text-gray-100 focus:border-amber-500 focus:outline-none"
                />
              </label>
              <div className="grid grid-cols-2 gap-2.5">
                <label className="block space-y-1">
                  <span className="text-[11px] text-gray-400 block">{t.artistLabel}</span>
                  <input
                    type="text"
                    value={config.artistText}
                    onChange={(e) => onUpdateConfig({ artistText: e.target.value })}
                    className="w-full rounded-md bg-[#141821] border border-[#262B38] px-3 py-1.5 text-xs text-gray-100 focus:border-amber-500 focus:outline-none"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] text-gray-400 block">{t.albumLabel}</span>
                  <input
                    type="text"
                    value={config.albumText}
                    onChange={(e) => onUpdateConfig({ albumText: e.target.value })}
                    className="w-full rounded-md bg-[#141821] border border-[#262B38] px-3 py-1.5 text-xs text-gray-100 focus:border-amber-500 focus:outline-none"
                  />
                </label>
              </div>
            </div>

            <div className="space-y-2">
              <span className="text-xs font-semibold text-gray-200 block">{t.textAnimLabel}</span>
              <div className="grid grid-cols-2 gap-1.5">
                {TEXT_ANIMS.map((animId) => (
                  <button
                    key={animId}
                    type="button"
                    onClick={() => onUpdateConfig({ textAnimation: animId })}
                    className={`py-1.5 px-2.5 rounded-md border text-left text-[11px] font-medium transition-colors cursor-pointer truncate ${
                      config.textAnimation === animId
                        ? 'border-amber-500/70 bg-amber-500/15 text-amber-300'
                        : 'border-[#262B38] bg-[#141821] text-gray-300 hover:border-gray-500'
                    }`}
                  >
                    {t.textAnims[animId]}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <span className="text-xs font-semibold text-gray-200 block">{t.fontFamilyLabel}</span>
              <div className="grid grid-cols-2 gap-1.5">
                {FONT_OPTIONS.map((font) => (
                  <button
                    key={font.id}
                    type="button"
                    onClick={() => onUpdateConfig({ fontFamily: font.id })}
                    style={{ fontFamily: `"${font.id}", sans-serif` }}
                    className={`p-2 rounded-md border text-left transition-colors cursor-pointer ${
                      config.fontFamily === font.id
                        ? 'border-amber-500/70 bg-amber-500/15 text-amber-200'
                        : 'border-[#262B38] bg-[#141821] text-gray-200 hover:border-gray-500'
                    }`}
                  >
                    <div className="text-xs font-semibold truncate">{font.label}</div>
                    <div className="text-[10px] text-gray-400 font-sans">
                      {lang === 'ru' ? font.categoryRu : font.categoryEn}
                    </div>
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <span className="text-[11px] text-gray-400 block">{t.fontWeightLabel}</span>
                <div className="grid grid-cols-3 gap-1">
                  {([400, 600, 700] as const).map((w) => (
                    <button
                      key={w}
                      type="button"
                      onClick={() => onUpdateConfig({ fontWeight: w })}
                      className={`py-1 rounded border text-[11px] font-mono tabular-nums cursor-pointer ${
                        config.fontWeight === w
                          ? 'border-amber-500/70 bg-amber-500/15 text-amber-300'
                          : 'border-[#262B38] bg-[#141821] text-gray-300'
                      }`}
                    >
                      {w}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="text-[11px] text-gray-400 block">{t.textPlacementLabel}</span>
                <div className="grid grid-cols-3 gap-1">
                  {(['bottom', 'center', 'top'] as TextPlacement[]).map((pos) => (
                    <button
                      key={pos}
                      type="button"
                      onClick={() => onUpdateConfig({ textPlacement: pos })}
                      className={`py-1 rounded border text-[11px] cursor-pointer truncate px-1 ${
                        config.textPlacement === pos
                          ? 'border-amber-500/70 bg-amber-500/15 text-amber-300'
                          : 'border-[#262B38] bg-[#141821] text-gray-300'
                      }`}
                    >
                      {pos === 'bottom' ? t.posBottom : pos === 'center' ? t.posCenter : t.posTop}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <span className="text-[11px] text-gray-400 block">{t.textAlignLabel}</span>
                <div className="grid grid-cols-3 gap-1">
                  {(['left', 'center', 'right'] as TextAlignMode[]).map((al) => (
                    <button
                      key={al}
                      type="button"
                      onClick={() => onUpdateConfig({ textAlign: al })}
                      className={`py-1 rounded border text-[11px] cursor-pointer truncate px-1 ${
                        config.textAlign === al
                          ? 'border-amber-500/70 bg-amber-500/15 text-amber-300'
                          : 'border-[#262B38] bg-[#141821] text-gray-300'
                      }`}
                    >
                      {al === 'left' ? t.alignLeft : al === 'center' ? t.alignCenter : t.alignRight}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="text-[11px] text-gray-400 block">{t.textBackdropLabel}</span>
                <div className="grid grid-cols-3 gap-1">
                  {(
                    [
                      { id: 'none', label: t.backdropNone },
                      { id: 'accent_line', label: t.backdropLine },
                      { id: 'glass_box', label: t.backdropBox },
                    ] as { id: TextBackdropMode; label: string }[]
                  ).map((bd) => (
                    <button
                      key={bd.id}
                      type="button"
                      onClick={() => onUpdateConfig({ textBackdrop: bd.id })}
                      className={`py-1 rounded border text-[11px] cursor-pointer truncate px-1 ${
                        config.textBackdrop === bd.id
                          ? 'border-amber-500/70 bg-amber-500/15 text-amber-300'
                          : 'border-[#262B38] bg-[#141821] text-gray-300'
                      }`}
                    >
                      {bd.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <label className="flex items-center justify-between text-xs text-gray-300 cursor-pointer">
              <span>{t.textUppercaseLabel}</span>
              <input
                type="checkbox"
                checked={config.textUppercase}
                onChange={(e) => onUpdateConfig({ textUppercase: e.target.checked })}
                className="accent-amber-500 w-4 h-4 rounded cursor-pointer"
              />
            </label>

            <div className="space-y-3">
              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-gray-300">{t.fontSizeLabel}</span>
                  <span className="font-mono tabular-nums text-gray-200">
                    {Math.round(config.fontSizeScale * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.65}
                  max={1.45}
                  step={0.05}
                  value={config.fontSizeScale}
                  onChange={(e) => onUpdateConfig({ fontSizeScale: Number(e.target.value) })}
                  className="w-full studio-slider"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-gray-300">{t.letterSpacingLabel}</span>
                  <span className="font-mono tabular-nums text-gray-200">
                    {config.letterSpacingEm.toFixed(2)}em
                  </span>
                </div>
                <input
                  type="range"
                  min={-0.02}
                  max={0.16}
                  step={0.01}
                  value={config.letterSpacingEm}
                  onChange={(e) => onUpdateConfig({ letterSpacingEm: Number(e.target.value) })}
                  className="w-full studio-slider"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-gray-300">{t.textShadowLabel}</span>
                  <span className="font-mono tabular-nums text-gray-200">
                    {Math.round(config.textShadowStrength * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={config.textShadowStrength}
                  onChange={(e) => onUpdateConfig({ textShadowStrength: Number(e.target.value) })}
                  className="w-full studio-slider"
                />
              </div>
            </div>

            <div className="space-y-2 pt-1 border-t border-[#262B38]">
              <span className="text-xs font-semibold text-gray-200 flex items-center gap-1.5">
                <Palette className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                <span>{t.colorSchemeLabel}</span>
              </span>
              <div className="grid grid-cols-2 gap-1.5">
                {COLOR_SCHEMES.map((scheme) => {
                  const active = config.colorSchemeId === scheme.id;
                  return (
                    <button
                      key={scheme.id}
                      type="button"
                      onClick={() => onUpdateConfig({ colorSchemeId: scheme.id })}
                      className={`p-2 rounded-md border flex items-center gap-2 text-left transition-colors cursor-pointer ${
                        active
                          ? 'border-amber-500/70 bg-amber-500/12'
                          : 'border-[#262B38] bg-[#141821] hover:border-gray-500'
                      }`}
                    >
                      <span
                        className="w-4 h-4 rounded-sm shrink-0 border border-white/15"
                        style={{
                          background: `linear-gradient(135deg, ${scheme.textColor} 45%, ${scheme.accentColor} 55%)`,
                        }}
                      />
                      <span className="text-[11px] font-medium text-gray-200 truncate">
                        {lang === 'ru' ? scheme.nameRu : scheme.nameEn}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <label className="flex items-center justify-between rounded-md border border-[#262B38] bg-[#141821] px-2.5 py-1.5 cursor-pointer">
                  <span className="text-[11px] text-gray-300">{t.customTextColorLabel}</span>
                  <input
                    type="color"
                    value={config.customTextColor}
                    onChange={(e) =>
                      onUpdateConfig({
                        colorSchemeId: 'custom',
                        customTextColor: e.target.value,
                      })
                    }
                    className="w-6 h-5 bg-transparent border-0 cursor-pointer"
                  />
                </label>
                <label className="flex items-center justify-between rounded-md border border-[#262B38] bg-[#141821] px-2.5 py-1.5 cursor-pointer">
                  <span className="text-[11px] text-gray-300">{t.customAccentColorLabel}</span>
                  <input
                    type="color"
                    value={config.customAccentColor}
                    onChange={(e) =>
                      onUpdateConfig({
                        colorSchemeId: 'custom',
                        customAccentColor: e.target.value,
                      })
                    }
                    className="w-6 h-5 bg-transparent border-0 cursor-pointer"
                  />
                </label>
              </div>

              <div className="space-y-1 pt-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-gray-400">{t.accentHueLabel}</span>
                  <span className="font-mono tabular-nums text-gray-200">
                    {hexToHueDeg(config.customAccentColor)}° · {config.customAccentColor.toUpperCase()}
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={360}
                  step={1}
                  aria-label={t.accentHueLabel}
                  value={hexToHueDeg(config.customAccentColor)}
                  onChange={(e) => {
                    const [, s, v] = hexToHsv(config.customAccentColor);
                    onUpdateConfig({
                      colorSchemeId: 'custom',
                      customAccentColor: hsvToHex(
                        Number(e.target.value),
                        Math.max(0.75, s),
                        Math.max(0.85, v)
                      ),
                    });
                  }}
                  className="w-full studio-hue-slider"
                />
              </div>
            </div>
          </>
  );
}
