"use client";

import { useEffect, useMemo, useState } from "react";
import { BufferGeometry, DoubleSide, Group, LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial, type Object3D } from "three";
import context from "@/data/skill5/herald-site.json";
import {
  attributeGeometry,
  clipPath,
  clipPolygon,
  clipRoad,
  displayBuildingGeometry,
  displayRoads,
  elevatedDeckGeometry,
  flatGeometry,
  groundRoadBlocks,
  groundRoadGeometry,
  inStudy,
  loopAttribute,
  metromoverGeometry,
  pathAttribute,
  pruneContextRoads,
  regularizeRing,
  regularizeRoad,
  ringCentroid,
  slabGeometry,
  studyLandRing,
  tidyLocalRoads,
} from "@/components/site/site-geometry";
import { elevatedDeckRoads } from "@/lib/skill5/deck-surface";
import { designSiteFromParcel } from "@/lib/skill5/design-site";
import type { SiteContext } from "@/lib/skill5/site-model";

const site = context as SiteContext;

/** The same Herald Plaza site, in stored site feet, for a viewport that already flips Z. */
export function attachSiteContext(parent: Object3D, onChange?: () => void) {
  const prepared = prepareSite(site);
  const materials = {
    land: new MeshBasicMaterial({ color: "#070707", side: DoubleSide }),
    water: new MeshBasicMaterial({ color: "#0c2426", side: DoubleSide }),
    road: new MeshBasicMaterial({ color: "#5a5e60", side: DoubleSide }),
    deck: new MeshBasicMaterial({ color: "#3c4144", side: DoubleSide }),
    guide: new MeshBasicMaterial({ color: "#5c6366", side: DoubleSide }),
    mass: new MeshBasicMaterial({ color: "#8e9498", side: DoubleSide, transparent: true, opacity: 0.92 }),
    coast: new LineBasicMaterial({ color: "#1f6d72" }),
    parcel: new LineBasicMaterial({ color: "#ffffff" }),
    flat: new LineBasicMaterial({ color: "#707070", transparent: true, opacity: 0.7 }),
  };
  const group = new Group();
  group.name = "site-context";
  const mesh = (geometry: BufferGeometry, material: MeshBasicMaterial) => {
    const solid = new Mesh(geometry, material);
    solid.frustumCulled = false;
    group.add(solid);
  };
  const lines = (geometry: BufferGeometry, material: LineBasicMaterial, order = 0) => {
    const mark = new LineSegments(geometry, material);
    mark.frustumCulled = false;
    mark.renderOrder = order;
    group.add(mark);
  };
  mesh(prepared.land, materials.land);
  mesh(prepared.water, materials.water);
  mesh(prepared.elevated, materials.deck);
  mesh(prepared.guideway, materials.guide);
  lines(prepared.coast, materials.coast);
  lines(prepared.footprints, materials.flat);
  lines(prepared.parcel, materials.parcel, 4);
  parent.add(group);
  let cancel = false;
  const added: BufferGeometry[] = [];
  void displayBuildingGeometry(prepared.visible, {
    roads: prepared.groundRoads,
    blocked: prepared.roadBlocks,
    limits: prepared.roadLimits,
  }).then((geometry) => {
    if (cancel) {
      geometry.dispose();
      return;
    }
    added.push(geometry);
    mesh(geometry, materials.mass);
    onChange?.();
  });
  void groundRoadGeometry(prepared.groundRoads, prepared.roadBlocks, prepared.roadLimits, true).then((geometry) => {
    if (cancel) {
      geometry.dispose();
      return;
    }
    added.push(geometry);
    mesh(geometry, materials.road);
    onChange?.();
  });
  return () => {
    cancel = true;
    parent.remove(group);
    prepared.land.dispose();
    prepared.water.dispose();
    prepared.coast.dispose();
    prepared.parcel.dispose();
    prepared.elevated.dispose();
    prepared.guideway.dispose();
    prepared.footprints.dispose();
    for (const geometry of added) geometry.dispose();
    Object.values(materials).forEach((material) => material.dispose());
  };
}

/** The same Herald Plaza site the other labs draw. Shown only while the Site layer is on. */
export function SiteContextLayer() {
  const prepared = useMemo(() => prepareSite(site), []);
  const [buildings, setBuildings] = useState<BufferGeometry | null>(null);
  const [roads, setRoads] = useState<BufferGeometry | null>(null);
  const materials = useMemo(() => ({
    land: new MeshBasicMaterial({ color: "#070707", side: DoubleSide }),
    water: new MeshBasicMaterial({ color: "#0c2426", side: DoubleSide }),
    road: new MeshBasicMaterial({ color: "#5a5e60", side: DoubleSide }),
    deck: new MeshBasicMaterial({ color: "#3c4144", side: DoubleSide }),
    guide: new MeshBasicMaterial({ color: "#5c6366", side: DoubleSide }),
    mass: new MeshBasicMaterial({ color: "#8e9498", side: DoubleSide, transparent: true, opacity: 0.92 }),
    coast: new LineBasicMaterial({ color: "#1f6d72" }),
    parcel: new LineBasicMaterial({ color: "#ffffff" }),
    flat: new LineBasicMaterial({ color: "#707070", transparent: true, opacity: 0.7 }),
  }), []);

  useEffect(() => () => {
    prepared.land.dispose();
    prepared.water.dispose();
    prepared.coast.dispose();
    prepared.parcel.dispose();
    prepared.elevated.dispose();
    prepared.guideway.dispose();
    prepared.footprints.dispose();
    Object.values(materials).forEach((material) => material.dispose());
  }, [materials, prepared]);

  useEffect(() => {
    let cancel = false;
    let installed: BufferGeometry | null = null;
    void displayBuildingGeometry(prepared.visible, {
      roads: prepared.groundRoads,
      blocked: prepared.roadBlocks,
      limits: prepared.roadLimits,
    }).then((geometry) => {
      if (cancel) {
        geometry.dispose();
        return;
      }
      installed = geometry;
      setBuildings(geometry);
    });
    return () => {
      cancel = true;
      installed?.dispose();
      setBuildings(null);
    };
  }, [prepared]);

  useEffect(() => {
    let cancel = false;
    let installed: BufferGeometry | null = null;
    void groundRoadGeometry(prepared.groundRoads, prepared.roadBlocks, prepared.roadLimits, true).then((geometry) => {
      if (cancel) {
        geometry.dispose();
        return;
      }
      installed = geometry;
      setRoads(geometry);
    });
    return () => {
      cancel = true;
      installed?.dispose();
      setRoads(null);
    };
  }, [prepared]);

  return (
    <group name="site-context">
      <mesh geometry={prepared.land} material={materials.land} frustumCulled={false} />
      <mesh geometry={prepared.water} material={materials.water} frustumCulled={false} />
      {roads ? <mesh geometry={roads} material={materials.road} frustumCulled={false} /> : null}
      <mesh geometry={prepared.elevated} material={materials.deck} frustumCulled={false} />
      <mesh geometry={prepared.guideway} material={materials.guide} frustumCulled={false} />
      <lineSegments geometry={prepared.coast} material={materials.coast} frustumCulled={false} />
      <lineSegments geometry={prepared.footprints} material={materials.flat} frustumCulled={false} />
      {buildings ? <mesh geometry={buildings} material={materials.mass} frustumCulled={false} /> : null}
      <lineSegments geometry={prepared.parcel} material={materials.parcel} frustumCulled={false} renderOrder={4} />
    </group>
  );
}

function prepareSite(context: SiteContext) {
  const visible = context.buildings.filter((building) => {
    const [x, z] = ringCentroid(building.ring);
    return inStudy(x, z);
  });
  const sourceRoads = tidyLocalRoads(pruneContextRoads(displayRoads(context.roads)));
  const clipped = (roads: typeof sourceRoads) => roads.map((road) => regularizeRoad(road)).flatMap((road) => clipRoad(road));
  const groundRoads = clipped(sourceRoads.filter((road) => !road.elevated));
  const design = designSiteFromParcel(context.site.ring);
  const flats = visible.filter((building) => building.heightFeet === null);
  return {
    visible,
    groundRoads,
    roadBlocks: groundRoadBlocks(visible, context.water.ring, design.ring),
    roadLimits: [clipPolygon(context.water.ring), design.ring],
    land: flatGeometry(studyLandRing(context.water.ring), 0),
    water: slabGeometry(clipPolygon(context.water.ring), 0.5, 0),
    coast: attributeGeometry(pathAttribute(clipPath(context.coastline.path), 0.25, false)),
    parcel: attributeGeometry(loopAttribute([design.ring], 1.1)),
    elevated: elevatedDeckGeometry(clipped(elevatedDeckRoads(sourceRoads)), false),
    guideway: metromoverGeometry(context.origin),
    footprints: attributeGeometry(loopAttribute(
      flats.flatMap((building) => [
        clipPolygon(regularizeRing(building.ring)),
        ...(building.holes ?? []).map((hole) => clipPolygon(regularizeRing(hole))),
      ].filter((ring) => ring.length >= 3)),
      0.4,
    )),
  };
}
