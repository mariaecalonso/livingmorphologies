import { readFileSync, writeFileSync } from "node:fs";

const oldHeight = 1031;
let svg = readFileSync("public/a07-cluster-plan.svg", "utf8");
svg = svg.replace(/<text x="36" y="22"[\s\S]*?<\/text>\s*/, "");
svg = svg.replace(/<text x="422" y="1019"[\s\S]*?<\/text>\s*/, "");
svg = svg.replace(
  /<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"\/>/g,
  (_, x, y, w, h) => {
    const nx = oldHeight - Number(y) - Number(h);
    const ny = Number(x);
    return `<rect x="${nx}" y="${ny}" width="${h}" height="${w}"/>`;
  },
);
svg = svg.replace(/<text x="([\d.]+)" y="([\d.]+)">(.*?)<\/text>/g, (_, x, y, label) => {
  const nx = (oldHeight - Number(y)).toFixed(1);
  const ny = Number(x).toFixed(1);
  return `<text x="${nx}" y="${ny}">${label}</text>`;
});
svg = svg.replace(
  'width="492" height="1031" viewBox="0 0 492 1031"',
  'width="1031" height="492" viewBox="0 0 1031 492"',
);
svg = svg.replace(
  "</svg>",
  `<text x="36" y="22" fill="#49d7de" font-family="ui-monospace,monospace" font-size="12">W ↑</text>
<text x="960" y="470" fill="#49d7de" font-family="ui-monospace,monospace" font-size="12">N →</text>
</svg>`,
);
writeFileSync("public/a07-cluster-plan.svg", svg);
const canvasPath = "C:/Users/renat/.cursor/projects/c-Users-renat-livingmorphologies-main/canvases/a07-cluster-plan.canvas.tsx";
const canvas = `import { H1, Stack, Text } from "cursor/canvas";

const plan = ${JSON.stringify(svg)};

export default function A07ClusterPlan() {
  return (
    <Stack style={{ padding: 16, gap: 8 }}>
      <H1>A07 cluster plan</H1>
      <Text tone="secondary">Current model, separate from the lab. West is up, north is to the right. Labels omit the occ- prefix. The south workspace and private lobby are the mass at the left.</Text>
      <div dangerouslySetInnerHTML={{ __html: plan }} />
    </Stack>
  );
}
`;
writeFileSync(canvasPath, canvas);
console.log("west up");
