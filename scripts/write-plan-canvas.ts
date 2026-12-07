import { readFileSync, writeFileSync } from "node:fs";

const svg = readFileSync("C:/Users/renat/AppData/Local/Temp/a07-cluster-plan.svg", "utf8");
const tsx = `import { H1, Stack, Text } from "cursor/canvas";

const plan = ${JSON.stringify(svg)};

export default function A07ClusterPlan() {
  return (
    <Stack style={{ padding: 16, gap: 8 }}>
      <H1>A07 cluster plan</H1>
      <Text tone="secondary">Current model, separate from the lab. North is up, east is to the right. Labels omit the occ- prefix. The south workspace and private lobby are the mass at the bottom.</Text>
      <div dangerouslySetInnerHTML={{ __html: plan }} />
    </Stack>
  );
}
`;
writeFileSync("C:/Users/renat/.cursor/projects/c-Users-renat-livingmorphologies-main/canvases/a07-cluster-plan.canvas.tsx", tsx);
