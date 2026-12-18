import { redirect } from "next/navigation";

/** The Initial Cluster sheet stays in the project. Active navigation opens Engines. */
export default function ClusteringPage() {
  redirect("/lab/clustering/process");
}
