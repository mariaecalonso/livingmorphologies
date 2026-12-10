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
  /** Void-free cluster-reach test: void stays off and is not used for growth. */
  showVoid: false,
  showEnclosure: true,
  /** Off by default so the finished shell reads alone; Play can turn Growth on. */
  showGrowth: false,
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
};

function Chip({
  pressed,
  tone = "teal",
  onClick,
  children,
}: {
  pressed: boolean;
  tone?: "teal" | "terra";
  onClick: () => void;
  children: string;
}) {
  return (
    <button
      type="button"
      className="site-enclosure-chip"
      data-tone={tone}
      aria-pressed={pressed}
      onClick={onClick}
    >
      <i aria-hidden="true" />
      <span>{children}</span>
    </button>
  );
}

export function EnclosureLayersToolbar({ layers, onChange }: Props) {
  return (
    <div className="site-enclosure-toolbar" role="toolbar" aria-label="Enclosure layers">
      <div className="site-enclosure-toolbar-group" role="group" aria-label="Context">
        <em>Context</em>
        <Chip pressed={layers.showSolid} onClick={() => onChange({ showSolid: !layers.showSolid })}>Solid</Chip>
        <Chip pressed={layers.showVoid} onClick={() => onChange({ showVoid: !layers.showVoid })}>Void</Chip>
        <Chip pressed={layers.showSite} onClick={() => onChange({ showSite: !layers.showSite })}>Site</Chip>
      </div>
      <div className="site-enclosure-toolbar-rule" aria-hidden="true" />
      <div className="site-enclosure-toolbar-group" role="group" aria-label="Enclosure layers">
        <em>Enclosure</em>
        <Chip tone="terra" pressed={layers.showEnclosure} onClick={() => onChange({ showEnclosure: !layers.showEnclosure })}>Enclosure</Chip>
        <Chip tone="terra" pressed={layers.showGrowth} onClick={() => onChange({ showGrowth: !layers.showGrowth })}>Growth</Chip>
        <Chip tone="terra" pressed={layers.showSupport} onClick={() => onChange({ showSupport: !layers.showSupport })}>Support</Chip>
        <Chip tone="terra" pressed={layers.showSection} onClick={() => onChange({ showSection: !layers.showSection })}>Section</Chip>
      </div>
      <div className="site-enclosure-toolbar-rule" aria-hidden="true" />
      <div className="site-enclosure-toolbar-group" role="group" aria-label="Program">
        <em>Program</em>
        <Chip pressed={layers.showZoning} onClick={() => onChange({ showZoning: !layers.showZoning })}>Zoning</Chip>
        <Chip
          pressed={layers.showDegree}
          onClick={() => onChange({ showDegree: !layers.showDegree })}
        >
          Coverage
        </Chip>
        <Chip pressed={layers.showSecondary} onClick={() => onChange({ showSecondary: !layers.showSecondary })}>Secondary</Chip>
      </div>
    </div>
  );
}
