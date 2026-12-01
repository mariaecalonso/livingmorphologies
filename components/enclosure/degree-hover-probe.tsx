"use client";

import { useThree } from "@react-three/fiber";
import { useEffect, useRef } from "react";
import { Raycaster, Vector2, Vector3 } from "three";
import { RENDER_GROUP_SCALE } from "@/lib/skill5/render-frame";
import {
  nearestDegreeVolume,
  rayAabbDistance,
  type DegreeVolume,
} from "@/lib/enclosure/void-degree-field";

export type DegreeHoverTip = {
  name: string;
  coverage: number;
  x: number;
  y: number;
};

/**
 * Lightweight coverage hover — ray vs program AABBs only.
 * Avoids triangle raycasts against the habitable void mesh.
 */
export function DegreeHoverProbe({
  volumes,
  enabled,
  onHover,
}: {
  volumes: readonly DegreeVolume[];
  enabled: boolean;
  onHover: (tip: DegreeHoverTip | null) => void;
}) {
  const { camera, gl } = useThree();
  const volumesRef = useRef(volumes);
  const onHoverRef = useRef(onHover);
  volumesRef.current = volumes;
  onHoverRef.current = onHover;

  useEffect(() => {
    if (!enabled) {
      onHoverRef.current(null);
      return undefined;
    }
    const raycaster = new Raycaster();
    const pointer = new Vector2();
    const origin = new Vector3();
    const direction = new Vector3();
    let frame = 0;
    let lastKey = "";

    const onMove = (event: PointerEvent) => {
      cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const list = volumesRef.current;
        if (!list.length) {
          if (lastKey) {
            lastKey = "";
            onHoverRef.current(null);
          }
          return;
        }
        const rect = gl.domElement.getBoundingClientRect();
        if (rect.width < 1 || rect.height < 1) return;
        pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);
        /** Invert the presentation group scale ([1,1,-1]) into stored space. */
        origin.copy(raycaster.ray.origin);
        origin.x /= RENDER_GROUP_SCALE[0];
        origin.y /= RENDER_GROUP_SCALE[1];
        origin.z /= RENDER_GROUP_SCALE[2];
        direction.copy(raycaster.ray.direction);
        direction.x /= RENDER_GROUP_SCALE[0];
        direction.y /= RENDER_GROUP_SCALE[1];
        direction.z /= RENDER_GROUP_SCALE[2];
        direction.normalize();

        let best: DegreeVolume | null = null;
        let bestT = Infinity;
        for (const volume of list) {
          const t = rayAabbDistance(origin, direction, volume.min, volume.max);
          if (t == null || t >= bestT) continue;
          bestT = t;
          best = volume;
        }
        if (!best) {
          // Fallback: nearest volume to a point along the ray.
          const sample = origin.clone().addScaledVector(direction, 40);
          best = nearestDegreeVolume(sample.x, sample.y, sample.z, list);
        }
        const key = best ? `${best.key}:${Math.round(best.coverage * 100)}` : "";
        if (!best) {
          if (lastKey) {
            lastKey = "";
            onHoverRef.current(null);
          }
          return;
        }
        // Only publish when the room changes — avoids re-rendering on every mouse pixel.
        if (key === lastKey) return;
        lastKey = key;
        onHoverRef.current({
          name: best.name,
          coverage: best.coverage,
          x: event.clientX,
          y: event.clientY,
        });
      });
    };

    const onLeave = () => {
      cancelAnimationFrame(frame);
      lastKey = "";
      onHoverRef.current(null);
    };

    gl.domElement.addEventListener("pointermove", onMove, { passive: true });
    gl.domElement.addEventListener("pointerleave", onLeave);
    return () => {
      cancelAnimationFrame(frame);
      gl.domElement.removeEventListener("pointermove", onMove);
      gl.domElement.removeEventListener("pointerleave", onLeave);
      onHoverRef.current(null);
    };
  }, [camera, enabled, gl]);

  return null;
}
