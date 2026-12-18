import { redirect } from "next/navigation";

export const metadata = {
  title: "Rendering -+ Living Morphologies",
};

function keepQuery(params: Record<string, string | string[] | undefined>) {
  const next = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value == null) continue;
    if (Array.isArray(value)) value.forEach((item) => next.append(key, item));
    else next.set(key, value);
  }
  return next.toString();
}

/** Empty presentation surface. Diagrams live with the workflow and Rendering catalogue. */
export default async function PresentationDiagramsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = keepQuery(await searchParams);
  redirect(query ? `/lab/rendering?${query}` : "/lab/rendering");
}
