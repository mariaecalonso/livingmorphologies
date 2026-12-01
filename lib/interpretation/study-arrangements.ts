/**
 * Temporary Interpretation-owned placements of three finished Skill 4 meshes.
 * Transforms are site feet: X east, Y up, Z north, yaw about Y.
 * They are not Selected Assembly placements and are not written upstream.
 */

export type StudyRole = "Lobby" | "Workspace" | "Gathering";

export type StudyCluster = {
  role: StudyRole;
  programId: string;
  clusterId: string;
};

export type StudyPose = {
  x: number;
  y: number;
  z: number;
  rotationY: 0;
};

export type AxisBounds = {
  min: [number, number, number];
  max: [number, number, number];
};

export type StudyPair = {
  roles: [StudyRole, StudyRole];
  gapFeet: number;
  groundDeltaFeet: number;
  intersects: boolean;
  /** Axes on which the bounds are separated. Empty means the bounds overlap. */
  separatedOn: ("X" | "Y" | "Z")[];
};

export type StudyArrangement = {
  id: "compact" | "spatial" | "terraced";
  label: string;
  intent: string;
  poses: Record<StudyRole, StudyPose>;
  pairs: StudyPair[];
};

export const STUDY_CLUSTERS: readonly StudyCluster[] = [
  { role: "Lobby", programId: "public-lobby", clusterId: "public-lobby__0" },
  { role: "Workspace", programId: "product-design-studio", clusterId: "product-design-studio__0" },
  { role: "Gathering", programId: "waterfront-gathering", clusterId: "waterfront-gathering__0" },
];

const AXIS = ["X", "Y", "Z"] as const;

function round2(value: number) {
  return Math.round(value * 100) / 100;
}

function poseBox(bounds: AxisBounds, pose: StudyPose): AxisBounds {
  return {
    min: [
      round2(pose.x + bounds.min[0]),
      round2(pose.z + bounds.min[1]),
      round2(pose.y + bounds.min[2]),
    ],
    max: [
      round2(pose.x + bounds.max[0]),
      round2(pose.z + bounds.max[1]),
      round2(pose.y + bounds.max[2]),
    ],
  };
}

function pair(roleA: StudyRole, roleB: StudyRole, a: AxisBounds, b: AxisBounds, groundA: number, groundB: number): StudyPair {
  const gaps = AXIS.map((axis, index) => {
    if (a.max[index] < b.min[index]) return { axis, gap: round2(b.min[index] - a.max[index]) };
    if (b.max[index] < a.min[index]) return { axis, gap: round2(a.min[index] - b.max[index]) };
    return { axis, gap: 0 };
  });
  const separated = gaps.filter((item) => item.gap > 0);
  const gapFeet = separated.length === 0 ? 0 : round2(Math.hypot(...separated.map((item) => item.gap)));
  return {
    roles: [roleA, roleB],
    gapFeet,
    groundDeltaFeet: round2(groundB - groundA),
    intersects: separated.length === 0,
    separatedOn: separated.map((item) => item.axis),
  };
}

/**
 * Bounds are the identity pose in the analysis frame: X east, Y north, Z up, ground at 0.
 * Yaw stays 0, so those horizontal extents are the placed extents.
 */
export function buildStudyArrangements(bounds: Record<StudyRole, AxisBounds>): StudyArrangement[] {
  const lobby = bounds.Lobby;
  const workspace = bounds.Workspace;
  const gathering = bounds.Gathering;
  const compactGap = 5;
  const compactWorkspace: StudyPose = {
    x: round2(lobby.max[0] + compactGap + workspace.max[0]),
    y: 0,
    z: 0,
    rotationY: 0,
  };
  const compactGathering: StudyPose = {
    x: round2(lobby.max[0] + compactGap + gathering.max[0]),
    y: 0,
    z: round2(workspace.max[1] + compactGap + gathering.max[1]),
    rotationY: 0,
  };
  const court = 36;
  const split = 28;
  const spatialWorkspace: StudyPose = {
    x: round2(lobby.max[0] + court + workspace.max[0]),
    y: 0,
    z: split,
    rotationY: 0,
  };
  const spatialGathering: StudyPose = {
    x: round2(lobby.max[0] + court + gathering.max[0]),
    y: 0,
    z: -split,
    rotationY: 0,
  };
  const lobbyPose: StudyPose = { x: 0, y: 0, z: 0, rotationY: 0 };
  const arrangements: { id: StudyArrangement["id"]; label: string; intent: string; poses: Record<StudyRole, StudyPose> }[] = [
    {
      id: "compact",
      label: "Compact",
      intent: "Five-foot separations at one ground, close enough to study a direct connection.",
      poses: { Lobby: lobbyPose, Workspace: compactWorkspace, Gathering: compactGathering },
    },
    {
      id: "spatial",
      label: "Spatial",
      intent: "A shared open court east of the Lobby, between the Workspace and the Gathering.",
      poses: { Lobby: lobbyPose, Workspace: spatialWorkspace, Gathering: spatialGathering },
    },
    {
      id: "terraced",
      label: "Terraced",
      intent: "The compact plan, with mesh bottoms at 0, 8, and 16 feet.",
      poses: {
        Lobby: lobbyPose,
        Workspace: { ...compactWorkspace, y: 8 },
        Gathering: { ...compactGathering, y: 16 },
      },
    },
  ];
  return arrangements.map((arrangement) => {
    const boxes = {
      Lobby: poseBox(lobby, arrangement.poses.Lobby),
      Workspace: poseBox(workspace, arrangement.poses.Workspace),
      Gathering: poseBox(gathering, arrangement.poses.Gathering),
    };
    return {
      ...arrangement,
      pairs: [
        pair("Lobby", "Workspace", boxes.Lobby, boxes.Workspace, arrangement.poses.Lobby.y, arrangement.poses.Workspace.y),
        pair("Lobby", "Gathering", boxes.Lobby, boxes.Gathering, arrangement.poses.Lobby.y, arrangement.poses.Gathering.y),
        pair("Workspace", "Gathering", boxes.Workspace, boxes.Gathering, arrangement.poses.Workspace.y, arrangement.poses.Gathering.y),
      ],
    };
  });
}
