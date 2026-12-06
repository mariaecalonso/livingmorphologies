/** Demo Workflow chapters and the methodological sequence each one presents. */

/** Chapter 04 keeps the refined clustering board, and leaves it off the live pages. Set this to false to restore it. */
export const CLUSTERING_REFINEMENT_ARCHIVED = true;

export type DemoOperation = {
  label: string;
  /** Short verified quantity under the operation. */
  note?: string;
  /** The link from the previous operation runs both ways, as in design feedback. */
  twoWay?: boolean;
  /** Name of a hand-opened demonstration for this operation, shown in the location line while open. */
  feature?: string;
  /** Numeral shown with the label. An empty string leaves the numeral off. */
  mark?: string;
  /** The values are already set for the demonstration. */
  locked?: boolean;
};

export type DemoChapter = {
  id: string;
  index: string;
  title: string;
  /** Workflow stages this chapter presents, in order. */
  stages: readonly string[];
  sequence: readonly DemoOperation[];
  /** The chapter stays on its overview. Playback does not open a second layout. */
  overviewOnly?: boolean;
  /** The chapter opens on its explanations. It has no separate overview. */
  focusedOnly?: boolean;
  /**
   * Focused pages in place of an overview and an explanation.
   * Playback opens the first, then each next page. `sequence` stays the Process Overview list.
   * `holdMs` is how long playback stays on that page.
   */
  pages?: readonly { name: string; sequence: readonly DemoOperation[]; holdMs?: number }[];
  /** A page between chapters. It is not a cluster on the Process Overview. */
  video?: boolean;
};

export const DEMO_CHAPTERS: readonly DemoChapter[] = [
  {
    id: "research",
    index: "01",
    title: "Research + System Definition",
    stages: ["Typology Analysis", "Generative System"],
    sequence: [
      { label: "Precedents" },
      { label: "Typology Analysis" },
      { label: "Criteria + Descriptors", feature: "Archetype analysis" },
      { label: "Generative System Research" },
      { label: "Physarum Selection" },
    ],
  },
  {
    id: "video",
    index: "",
    title: "Video",
    stages: [],
    sequence: [],
    overviewOnly: true,
    video: true,
  },
  {
    id: "generative",
    index: "02",
    title: "Generative Development",
    stages: ["Physarum Logic", "Optimization"],
    sequence: [
      { label: "Architectural Input + Physarum Behavior" },
      { label: "Rule Translation" },
      { label: "2D Generation", feature: "Lab run" },
      { label: "Optimization" },
      { label: "Selected 2D Candidates" },
    ],
    pages: [
      {
        name: "Parameters Mapping",
        holdMs: 48000,
        sequence: [{ label: "Parameters Mapping", mark: "" }],
      },
      {
        name: "Agent Behaviour",
        holdMs: 48000,
        sequence: [{ label: "Agent Behaviour", mark: "" }],
      },
      {
        name: "Lab Simulation",
        holdMs: 64000,
        sequence: [
          { label: "Criteria Configuration", mark: "01", locked: true },
          { label: "Agent / Simulation", mark: "02" },
          { label: "Analysis", mark: "03" },
        ],
      },
      {
        name: "Initial Morphology Catalog",
        holdMs: 56000,
        sequence: [{ label: "Initial Morphology Catalog", mark: "03" }],
      },
      {
        name: "Optimization",
        holdMs: 80000,
        sequence: [{ label: "Optimization", mark: "" }],
      },
      {
        name: "Catalog Selection",
        holdMs: 50000,
        sequence: [{ label: "Catalog selection", mark: "" }],
      },
      {
        name: "Selected Candidates",
        holdMs: 40000,
        sequence: [{ label: "Selected for vertical propagation", mark: "" }],
      },
    ],
  },
  {
    id: "vertical",
    index: "03",
    title: "Vertical Propagation",
    stages: ["Vertical Propagation"],
    sequence: [
      { label: "Verified Z0" },
      { label: "24 Continuations" },
      { label: "Sampling / XYT Stack" },
      { label: "3D Formation" },
      { label: "Selection / Validation", feature: "Lab run" },
      { label: "Clustering" },
      { label: "Joint Refinement" },
    ],
    pages: [
      {
        name: "Process",
        holdMs: 100000,
        sequence: [{ label: "Process", mark: "01" }],
      },
      {
        name: "Iterations",
        holdMs: 110000,
        sequence: [{ label: "Iterations", mark: "02" }],
      },
      {
        name: "Final View",
        sequence: [{ label: "Final Morphology Catalogue" }],
      },
      {
        name: "Compatibility logic",
        holdMs: 56000,
        sequence: [{ label: "Compatibility logic", mark: "" }],
      },
      {
        name: "Clustering development",
        holdMs: 52000,
        sequence: [{ label: "Clustering development", mark: "" }],
      },
      {
        name: "Graph and WFC",
        holdMs: 48000,
        sequence: [{ label: "Graph and WFC", mark: "" }],
      },
      {
        name: "Refinement",
        holdMs: 48000,
        sequence: [{ label: "Refinement", mark: "" }],
      },
      {
        name: "Cluster catalog",
        holdMs: 56000,
        sequence: [{ label: "Cluster catalog", mark: "" }],
      },
    ],
  },
  {
    id: "context",
    index: "04",
    title: "Design Context",
    stages: CLUSTERING_REFINEMENT_ARCHIVED ? ["The Client", "Site Analysis"] : ["The Client", "Site Analysis", "Clustering"],
    sequence: [
      { label: "Client" },
      { label: "Site Analysis" },
      ...(CLUSTERING_REFINEMENT_ARCHIVED ? [] : [{ label: "Clustering Refinement" }]),
    ],
    pages: [
      {
        name: "Client",
        holdMs: 28000,
        sequence: [{ label: "Client", mark: "" }],
      },
      {
        name: "Site Analysis",
        holdMs: 42000,
        sequence: [{ label: "Site Analysis", mark: "" }],
      },
      ...(CLUSTERING_REFINEMENT_ARCHIVED ? [] : [{
        name: "Clustering Refinement",
        holdMs: 36000,
        sequence: [{ label: "Clustering refinement", mark: "" }],
      }]),
    ],
  },
  {
    id: "strategy",
    index: "05",
    title: "Site Strategy",
    stages: ["Site Strategy", "Zoning"],
    sequence: [
      { label: "Site Strategy Lab Simulation" },
      { label: "Zoning Simulation" },
    ],
    pages: [
      {
        name: "Site Strategy Lab Simulation",
        holdMs: 110000,
        sequence: [{ label: "Site strategy lab simulation", mark: "" }],
      },
      {
        name: "Zoning Simulation",
        holdMs: 44000,
        sequence: [{ label: "Zoning simulation", mark: "" }],
      },
    ],
  },
  {
    id: "connection",
    index: "06",
    title: "Cluster Connection",
    stages: ["Hybrid Cluster", "Cluster Placement", "Void and Enclosure"],
    sequence: [
      { label: "Hybrid Process" },
      { label: "Hybrid Simulation" },
      { label: "Hybrid Catalog" },
      { label: "Cluster Placement" },
      { label: "Void and Enclosure" },
    ],
    pages: [
      {
        name: "Hybrid Process",
        holdMs: 42000,
        sequence: [{ label: "Hybrid Process", mark: "" }],
      },
      {
        name: "Hybrid Simulation",
        holdMs: 42000,
        sequence: [{ label: "Hybrid Simulation", mark: "" }],
      },
      {
        name: "Hybrid Catalog",
        holdMs: 86000,
        sequence: [{ label: "Hybrid Catalog", mark: "" }],
      },
      {
        name: "Cluster Placement",
        holdMs: 56000,
        sequence: [{ label: "Cluster placement", mark: "" }],
      },
      {
        name: "Void and Enclosure",
        holdMs: 42000,
        sequence: [{ label: "Void and enclosure", mark: "" }],
      },
    ],
  },
  {
    id: "interpretation",
    index: "07",
    title: "Architectural Interpretation",
    stages: ["Final enclosure", "Process", "Slicing", "Drawings"],
    sequence: [
      { label: "Final enclosure" },
      { label: "Process" },
      { label: "Slicing" },
      { label: "Drawings" },
    ],
    pages: [
      {
        name: "Final enclosure",
        holdMs: 42000,
        sequence: [{ label: "Final enclosure", mark: "" }],
      },
      {
        name: "Process",
        holdMs: 42000,
        sequence: [{ label: "Process", mark: "" }],
      },
      {
        name: "Slicing",
        holdMs: 42000,
        sequence: [{ label: "Slicing", mark: "" }],
      },
      {
        name: "Drawings",
        holdMs: 42000,
        sequence: [{ label: "Drawings", mark: "" }],
      },
    ],
  },
  {
    id: "product",
    index: "08",
    title: "Final Product",
    stages: ["Rendering"],
    sequence: [
      { label: "Rendering" },
    ],
    pages: [
      {
        name: "Rendering",
        holdMs: 52000,
        sequence: [{ label: "Rendering", mark: "" }],
      },
    ],
  },
];

/** Process Overview clusters, in board order, with their index in `DEMO_CHAPTERS`. */
export const DEMO_BOARD = DEMO_CHAPTERS.flatMap((chapter, index) => (chapter.video ? [] : [{ chapter, index }]));

/** Every presentation duration, in milliseconds. Tune here. */
export const DEMO_TIMING = {
  /** Full Process Overview before Chapter 01. */
  processOverviewMs: 12000,
  /** A chapter's centred sequence. */
  chapterOverviewMs: 10000,
  /** A chapter's focused explanation. */
  chapterFocusedMs: 18000,
  /** Approved organism introduction between chapters 01 and 02. */
  videoMs: 28.5 * 1000,
  /** Overview-to-focused move and content reveal. */
  transitionMs: 700,
  /** An operation brightening and growing as the light reaches it, and settling after. */
  litMs: 450,
} as const;
