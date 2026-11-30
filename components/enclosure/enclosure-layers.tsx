"use client";

export type EnclosureLayerState = {
  showSolid: boolean;
  showVoid: boolean;
  showEnclosure: boolean;
  showGrowth: boolean;
  showSite: boolean;
  showSupport: boolean;
  showSection: boolean;
  showZoning: boolean;
  showSecondary: boolean;
  showDegree: boolean;
};

export const DEFAULT_ENCLOSURE_LAYERS: EnclosureLayerState = {
  showSolid: true,
  showVoid: true,
  showEnclosure: true,
  showGrowth: true,
  showSite: false,
  showSupport: false,
  showSection: false,
  showZoning: false,
  showSecondary: false,
  showDegree: false,
};

type Props = {
  layers: EnclosureLayerState;
  onChange: (next: Partial<EnclosureLayerState>) => void;
  playHint?: boolean;
};

export function EnclosureLayersPanel({ layers, onChange, playHint = false }: Props) {
  return (
    <section className="site-block site-enclosure-layers-panel" aria-label="Layers">
      <h2 className="site-subtitle">Layers</h2>
      <div className="site-enclosure-layers-group" role="group" aria-label="Context">
        <span>Context</span>
        <button type="button" aria-pressed={layers.showSolid} onClick={() => onChange({ showSolid: !layers.showSolid })}>Solid</button>
        <button type="button" aria-pressed={layers.showVoid} onClick={() => onChange({ showVoid: !layers.showVoid })}>Void</button>
        <button type="button" aria-pressed={layers.showSite} onClick={() => onChange({ showSite: !layers.showSite })}>Site</button>
      </div>
      <div className="site-enclosure-layers-group" role="group" aria-label="Enclosure">
        <span>Enclosure</span>
        <button type="button" aria-pressed={layers.showEnclosure} onClick={() => onChange({ showEnclosure: !layers.showEnclosure })}>Enclosure</button>
        <button type="button" aria-pressed={layers.showGrowth} onClick={() => onChange({ showGrowth: !layers.showGrowth })}>Growth</button>
        <button type="button" aria-pressed={layers.showSupport} onClick={() => onChange({ showSupport: !layers.showSupport })}>Support</button>
        <button type="button" aria-pressed={layers.showSection} onClick={() => onChange({ showSection: !layers.showSection })}>Section</button>
      </div>
      <div className="site-enclosure-layers-group" role="group" aria-label="Program">
        <span>Program</span>
        <button type="button" aria-pressed={layers.showZoning} onClick={() => onChange({ showZoning: !layers.showZoning })}>Zoning</button>
        <button type="button" aria-pressed={layers.showSecondary} onClick={() => onChange({ showSecondary: !layers.showSecondary })}>Secondary</button>
        <button
          type="button"
          aria-pressed={layers.showDegree}
          onClick={() => onChange({
            showDegree: !layers.showDegree,
            showSecondary: !layers.showDegree ? true : layers.showSecondary,
          })}
        >
          Degree
        </button>
      </div>
      {playHint ? (
        <p className="site-note">Play to grow the enclosure. Until then only Solid and Void show.</p>
      ) : null}
    </section>
  );
}
