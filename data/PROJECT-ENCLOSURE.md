# How the locked Primary Enclosure was made

The Primary Enclosure is the outside of the building: one porous membrane that sits on the cluster exteriors and reaches across the gaps as thicker, rounded members. It is locked. Later work may color it, smooth it for display, or fill the gap between its two skins. It may not regrow the branches, the pores, the pockets, or the offsets.

It is not the official Final Enclosed Model. That model is still empty, because it is supposed to wrap a finished interior. What exists is a test body built from the placed clusters of assembly A07 and the habitable void, then saved as a provisional reference.

## What it takes in

The selected assembly, A07: 54 placed cluster solids, the chosen site network, and the cached habitable void. The void is treated as solid only long enough to find the outside of the combined body. Interior faces of the clusters, and the inside of the void, are left out. A thin gap between a cluster and the void is closed so that crack is not read as outside.

Three lobby points on that network start the body: public, private, and experimental. Each is dropped onto the exterior at about 5 feet above the ground.

Two maps are painted on that exterior before the sheet is built. Openness says how porous a face may be: a lobby face is fully open, a gathering face is a little over half open, a workspace face is nearly closed, and a mixed pair is the average of its two kinds. Span says whether a face sits on a cluster or bridges open void. A face within about 3.4 feet of a solid counts as cluster. By about 8 feet it counts as void. The change is gradual.

The saved capture used the already cached exterior. It did not extract the surface again and it did not replay the growth crawl. That cache is keyed to A07 as saved on 26 November 2026, the selected network, and 54 solids. The exterior cell is 3 feet. The exterior has 48,984 faces.

## The steps

The cluster solids and the void are unioned on a 3-foot grid. Air is flooded around that mass. The faces that touch air are the outermost surface. If the mass is still in more than one piece, the closing radius grows from 1 foot to 3 feet until it is one body.

That surface is divided more finely, four steps along each coarse face, and welded so shared corners are one point. On the cluster side, sharp steps are rounded onto the sheet. A corner may lift at most 3.4 feet. The smallest clearance off the original surface is 0.3 feet. A step is limited to 1.35 feet, and a fillet to 0.6 feet. The sheet is then softened. Cluster areas may drift only a little. Void-spanning areas may drift up to about 2.8 feet.

The sheet is given thickness as two skins. On a cluster the outer skin sits only a few tenths of a foot off the sheet. Across the void the outer skin deepens toward about 4 feet. The inner skin stays close to the sheet, so the void members are the thick ones. Edges of pores get a rim wall between the skins. Twenty-eight rounding passes then fatten those void members. They may move about 2.4 feet on the sheet and about 6.5 feet at a sharp edge. Cluster coat is held so it does not swell with them. The result reads as oval members rather than round pipes, on the same branches.

Pores are cut where the openness field is strong. A face starts to count as a hole at 0.32. Only the core, above 0.72, actually opens, so a shoulder of membrane stays and the sheet remains one network. Extra openings are cut near the three lobby seeds: within 14 feet in plan, and between 4 feet below the seed and 18 feet above it, and only on cluster-side faces. The saved reference records about 2,088 square feet of those entrance openings.

Where a face turns upward it is treated as roof, on the same sheet. That begins when the upward part of the face normal passes 0.4 and is complete at 0.78. Openness is pulled toward closed there, so the roof is mostly solid. Interpretation does not build this roof.

A growth crawl can play across this sheet in the lab, starting at the three lobbies and drawing veins as it goes. Those veins are a reveal of a sheet that already exists. They are not how the locked mesh was captured. Main veins are about 0.9 feet across, forks about 0.6, twigs about 0.4. The saved reference did not run that crawl.

After the lock, the live view may push the inner skin of void members about 2.8 feet inward and fill the space between the two skins so the membrane reads as one solid. That fill does not change pores, pockets, or branch layout. Smoothing for display is stored in the browser, not as a new primary file.

A secondary layer of small tubes can span some primary pockets. It is venation inside openings. It is not the exterior, and it is not part of the locked sheet. On this assembly the architecture studios, product studios, and research labs were not placed as named rooms, so many workspace pockets stay open on the primary sheet. The secondary capture covers 11 open pockets, 3 partly subdivided, 2 with finer branches, and 8 left on the primary shell.

## What it produces

The constructor’s own record is a mesh in memory: positions, thickness, pore, span, and a clearance audit of the cluster veil.

Cached inputs, under `data/skill5/.enclosure-cache/`: the test exterior (`test-substrate-v1.json`), the openness field, the span field, and the habitable void mesh.

The provisional copy used by interpretation is `data/interpretation/enclosure-reference/v1/`. It is marked provisional, not approved, and not an accepted model. `primary.bin` is the thickened sheet, about 1.8 million vertices and 3.5 million triangles. `exterior.bin` is the outer surface before that thickness. `roof.bin` and `openings.bin` are parts of the same capture. `secondary.bin` is the small inner venation. A review page sits beside them. The shell’s bounds run from about 69 feet west of the origin to 298 feet east, and from about 15 feet below the ground datum to 59 feet up. It extends a few feet outside the 54 cluster solids. Their centers differ by less than a foot.

The finished display shell, after smoothing and the solid fill, lives in the browser cache. It is not a project file.

## What it is allowed to touch

It may coat the outside of the clusters and grow across the open gaps. It may sit flush on an outer face and smooth that coat into one skin. It does not travel on the void surface, and it does not use the void as a hard mold. The void only helps define the domain.

It does not touch the void-facing interior of a cluster. That side belongs to interpretation. It does not write its skin into interior meshes. Walls that need to meet it are extended toward it as separate solids and stopped short.

It does not assign the named client rooms. It only knows lobby, gathering, and workspace. Program color is a later reading of the same sheet.

The direct fit that once projected the cluster veil back onto the original cluster meshes is withdrawn. Clearing a gap so the sheet never cuts a solid is still allowed. Changing thickness, pores, pockets, branch layout, or offsets is not, except the already authorized solid fill and the fuller rounded reading of the same void members.

## What it needs from interpretation

Enclosure’s real job is to wrap a finished interior at the outer shell of the Cluster Integration void. The interior must already be inside that shell: floors, morphological walls, supports, internal boundaries, circulation, connections, entrances, openings, and internal glazing. Exterior walls and the roof stay with enclosure.

That handoff is unfulfilled. It still needs a real inhabitable model, the spatial intentions, measurable protected volumes, the floor, and the internal elements. It must not include an exterior wall, an exterior roof, or an exterior skin. The pipeline has no geometry reference for the integrated model, and the builder that would turn that model into an enclosure body still returns nothing. Until that exists, the locked sheet keeps using the placed clusters and the void. A provisional interior does not replace them.

The void’s own standing is still unverified, so interpretation cannot yet accept a production interior that enclosure could wrap.

## How to check that an interior fits

Compare the interior with the inner skin, not with the outside of the membrane and not with the void alone. The void hugs the clusters. The enclosure sits a few feet outside them. They are different limits.

Cut a plan of the primary sheet at about 1 foot above the ground datum. That outline has to close. The floor is cut to it. Courtyards stay open. A wall may keep a floor cell where it lands outside that line, so contact is not lost, and that overflow is reported rather than silently fixed.

A wall is a candidate to meet the skin only if its outer face is within 3 feet of the floor’s outer edge, there is no floor beyond it, and it is within 15 feet of the skin. It may then extend to half a foot short of the inner surface, with about 2 feet of tolerance, and end in a flare. Where the skin is a pore, the wall stops at the nearest solid point or stays free. Internal walls are not extended. The skin itself is never copied into the wall mesh.

The cluster-side audit should show the sheet outside the original solids. A negative clearance means the sheet cut a solid.

The reference already checks a weaker condition: in plan, a sample of exterior face centers against three rooms only. That is not a test that the whole interior fits inside the inner skin.

## What is missing before the two can be joined

There is no accepted whole interior. The interpretation meshes are separate chunks, and the combined building file is not a closed solid. There is no official enclosed model, and the handoff list above is entirely open. The saved primary sheet is explicitly not approved. Named rooms are not on the enclosure, so it cannot yet know which pockets belong to a studio or a lab. Until the interior is one model inside the void shell, with a real geometry reference, the locked sheet and the interior stay side by side. Meeting them is a later wrap, not a merge of the two meshes.

## What I could not determine

- Whether the browser display shell, after the 2.8-foot seating and the solid fill, matches `primary.bin`, or only the lab view.
- The date and the person who declared the sheet locked, beyond the lock itself.
- A stored pass or fail for the whole interior against the inner skin. The notes say to report overflow and not to claim a pass that was not measured.
- Whether every workspace pocket left open is a decision or only a consequence of the named studios not being placed on A07. The capture states the second, and does not record a designer review of each pocket.
- How much of the habitable void mesh was regenerated for this enclosure and how much was reused from Cluster Integration. The enclosure reads the cached void and does not describe that earlier build.
