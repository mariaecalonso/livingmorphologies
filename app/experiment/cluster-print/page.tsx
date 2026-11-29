import type { Metadata } from "next";
import { ClusterPrintSelection } from "@/components/site/cluster-print-selection";
import "./print-selection.css";

export const metadata: Metadata = {
  title: "Cluster Print Selection — Living Morphologies",
};

export default function ClusterPrintPage() {
  return <ClusterPrintSelection />;
}
