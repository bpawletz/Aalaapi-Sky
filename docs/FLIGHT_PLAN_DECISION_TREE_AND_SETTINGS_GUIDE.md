# Aalaapi Sky Flight Plan Decision Trees & Settings Guide

Welcome to the definitive reference guide for mission planning, flight pattern selection, and parameter configuration in **Aalaapi Sky**.

This document outlines the operational logic, decision trees, parameter cascades, and settings applicability across all **26 flight patterns** supported by Aalaapi Sky for DJI Fly and multi-vendor drone autopilots.

---

## Table of Contents
1. [The Three-Tier Parameter Hierarchy](#1-the-three-tier-parameter-hierarchy)
2. [Flight Pattern Selection Decision Tree](#2-flight-pattern-selection-decision-tree)
3. [Flight Settings Decision Trees](#3-flight-settings-decision-trees)
   - [Capture Mode: Stop & Shoot vs. Continuous](#capture-mode-decision-tree)
   - [Gimbal Pitch & Camera Angle](#gimbal-pitch-decision-tree)
   - [Heading Mode & Aircraft Orientation](#heading-mode-decision-tree)
   - [Path & Turn Mode (Straight vs. Curved)](#path--turn-mode-decision-tree)
   - [Overlap & Altitude (GSD & Spatial Resolution)](#overlap--altitude-gsd-decision-tree)
4. [Flight Pattern Settings Applicability Matrix](#4-flight-pattern-settings-applicability-matrix)
5. [Pattern Deep Dives & Operational Recommendations](#5-pattern-deep-dives--operational-recommendations)
6. [Best Practice Value Ranges by Mission Type](#6-best-practice-value-ranges-by-mission-type)

---

## 1. The Three-Tier Parameter Hierarchy

All flight parameters in Aalaapi Sky (including Speed, Altitude, Turn/Path Mode, Capture Mode, Heading Mode, Hover Time, Camera Actions, and Zoom) follow a strict **Three-Tier Cascading Hierarchy**:

```
┌─────────────────────────────────────────────────────────────┐
│  Tier 1: Global Mission Failsafes & Defaults                │
│  (Sidebar Section 3: #mission-failsafes-section)            │
│  • Lost Connection Action (RTH, Continue, Land, Hover)      │
│  • Mission Finish Action (RTH, Land, Hover, First Waypoint) │
│  • Global Safe RTH Altitude & Drone Model Sensor Geometry   │
└──────────────────────────────┬──────────────────────────────┘
                               │ inherits / defaults to
                               ▼
┌─────────────────────────────────────────────────────────────┐
│  Tier 2: Layer Properties & Advanced Dynamics               │
│  (Sidebar Section 2: #pattern-settings-section)             │
│  • Each layer defaults to 'inherit' (resolves to Tier 1)    │
│  • When set explicitly, overrides Tier 1 for all waypoints  │
│    belonging to this layer                                  │
└──────────────────────────────┬──────────────────────────────┘
                               │ inherits / defaults to
                               ▼
┌─────────────────────────────────────────────────────────────┐
│  Tier 3: Individual Waypoint Overrides                      │
│  (2D Map Popup #waypoint-popup & 3D FPV HUD #fpv-editor)    │
│  • Each waypoint defaults to 'inherit' (resolves to Tier 2) │
│  • When configured on a specific node, takes absolute       │
│    precedence during WPML compilation                       │
└─────────────────────────────────────────────────────────────┘
```

> [!IMPORTANT]
> Settings set to `inherit` dynamically reflect updates made to their parent tier. Always prefer configuring parameters at the **Layer (Tier 2)** level for layer-wide consistency, and reserve **Waypoint (Tier 3)** overrides for specific situational maneuvers (such as a 5-second camera zoom dwell or a localized altitude climb over an obstacle).

---

## 2. Flight Pattern Selection Decision Tree

Use this decision tree to select the optimal flight pattern based on your site characteristics, asset geometry, and survey deliverables:

```mermaid
flowchart TD
    Start["What is your primary mission objective?"] --> Area["2D Area / Topographic Survey"]
    Start --> Structure["3D Structure / Asset Inspection"]
    Start --> Linear["Linear Corridor / Infrastructure"]
    Start --> Creative["Panoramic & Creative Media"]
    Start --> Spatial["Spatial Control & Georeferencing"]

    Area --> Flat{"Terrain / Target Profile?"}
    Flat -->|"Flat / Broad Topography"| SingleGrid["2D Map (single)<br>Nadir Grid -90° Gimbal<br>Orthomosaics & DEMs"]
    Flat -->|"Complex 3D Terrain / Stockpiles"| DoubleGrid["3D Splat (double)<br>Crosshatch Grid -60° Gimbal<br>Gaussian Splatting & Photogrammetry"]
    Flat -->|"Specific Bounded Compound / Frustum"| TargetSplat["Target Splat (target-splat)<br>Auto-Trimmed Oblique Grid<br>Max Battery Savings"]
    Flat -->|"Undulating Hills / Mines / Variable Terrain"| TerrainFollow["Terrain Following (DEM-Aware Grid)<br>Constant AGL & GSD<br>Copernicus 30m / GeoTIFF DEM"]
    Flat -->|"Arbitrary Irregular Property / Field"| PolygonGrid["Polygon Area Grid (polygon-grid)<br>Ray-Clipped Lawn-Mower Pass<br>Auto Optimal Sweep Angle"]

    Structure --> Geometry{"Structure Geometry?"}
    Geometry -->|"Cylindrical / Symmetrical Monolith"| OrbitChoice{"Single vs Multi-Tier?"}
    OrbitChoice -->|"Single Elevation Ring"| Orbit["Circular Orbit (orbit)<br>Fixed Inward Yaw & Oblique Pitch"]
    OrbitChoice -->|"Multi-Altitude Layers"| MultiOrbit["Multi-Tier Orbit (multi-orbit)<br>Top-Down or Bottom-Up Rings"]
    OrbitChoice -->|"Smooth Continuous Spiral"| ContinuousHelix["Continuous Helix (continuous-helix)<br>Corkscrew Orbit, Continuous Capture"]
    
    Structure -->|"Tall Lattice / Guyed Telecom Tower"| Tower["Tower Audit (tower)<br>Vertical/Horizontal Columns + Guy Wire Buffer"]
    Structure -->|"Flat Vertical Surface (Wall / Dam / Cliff)"| VerticalFacade["Vertical Facade (vertical-facade)<br>Planar Grid, 0° Gimbal Standoff"]
    Structure -->|"Residential Front + Under-Overhangs / Holiday Lights"| HouseOverhang["House Front & Overhangs (house-front-overhang)<br>3-Pass (-30°/0°/+25° Up) + Cross-Yaw + Corner Wrap"]
    Structure -->|"High-Detail Single POI Assessment"| StarPass["Star Pass (star-pass)<br>Cross-Hatch Diametric POI Flyovers"]
    Structure -->|"Hemisphere / Geodesic Monolith / 3DGS"| DomeShell["Hemispherical Dome (dome-shell)<br>Constant Radial Standoff (R)<br>Auto Inward Pitch + Zenith Cap"]
    Structure -->|"Combined Ortho + Facade Mesh"| HybridChoice{"Hybrid Complexity?"}
    HybridChoice -->|"Single Ring + Grid"| GridOrbitCombo["2D+3D Hybrid (grid-orbit-combo)<br>Nadir Top Grid + Perimeter Ring"]
    HybridChoice -->|"Multi-Ring + Grid"| GridMultiOrbitCombo["Multi-Tier Hybrid (grid-multi-orbit-combo)<br>Nadir Top Grid + Multi-Tier Rings"]

    Linear --> LinearType{"Corridor Type & Width?"}
    LinearType -->|"Single Centerline with Lateral Offset"| RoadFollowing["Road Following (road-following)<br>Offset Flight Path, Road-Focus Gimbal"]
    LinearType -->|"Wide Polyline Corridor / Multi-Swath"| Corridor["Corridor Mapping (corridor)<br>Multi-Pass Swaths + Turnaround Overshoots"]
    LinearType -->|"Closed Boundary Loop / Fenceline"| PerimeterPatrol["Perimeter Patrol (perimeter-patrol)<br>Closed Boundary Offset Loop<br>Inward / Outward / Tangent Yaw"]

    Creative --> MediaChoice{"Media Output?"}
    MediaChoice -->|"360° x 180° Virtual Tour Panorama"| PhotoSphere["Photo Sphere (photo-sphere)<br>Pitch Rings, Stop & Shoot Locked"]
    MediaChoice -->|"Cinematic Interval Video Transit"| Hyperlapse["Hyperlapse (hyperlapse)<br>Keyframed Spline Pitch & Smooth Yaw"]
    MediaChoice -->|"Nighttime Long-Exposure Vector Art"| LightArt["Light Art (light-art)<br>Auxiliary Drone LEDs, Smooth Splines"]
    MediaChoice -->|"Dynamic Cinematic Reveal / Crane / Boomerang"| CinematicReveal["Cinematic Reveal (cinematic-reveal)<br>Dronie Pull-Back Climb<br>Elliptical Boomerang Orbit"]

    Spatial --> SpatialType{"Spatial Operation?"}
    SpatialType -->|"Custom Manual Waypoint Sequence"| Freeform["Freeform (freeform)<br>Manual Waypoint Placement"]
    SpatialType -->|"3D Keep-Out Hazard / Restricted Zone"| Exclusion["Exclusion Zone<br>Box (exclusion-box) or Polygon (exclusion-freeform)"]
    SpatialType -->|"Legal Cadastral / Survey Reference Line"| Boundary["Boundary / Parcel (boundary-polygon)<br>Perimeter & Acreage Display"]
    SpatialType -->|"Survey Control Targets / ArUco / AprilTags"| Fiducial["Fiducial / GCPs (fiducial-markers)<br>GCP Coordinate Sheets & Target Printing"]
    SpatialType -->|"IAMSAR Wilderness Search & Rescue"| SarSearch["Search & Rescue (sar-search)<br>Expanding Square ESS<br>Victor Sierra Sector Search"]
```

---

## 3. Flight Settings Decision Trees

### Capture Mode Decision Tree
```mermaid
flowchart TD
    CapStart["Determine Camera Capture Mode"] --> Exp{"Is Camera Exposure Time Slow?<br>(Low light, ND filters, or SS < 1/500s)"}
    Exp -->|"Yes: Shutter Speed < 1/500s"| StopAndShoot["Stop & Shoot (stopAndShoot)<br>• Drone halts at waypoint, settles, fires shutter.<br>• Eliminates motion blur and rolling shutter skew.<br>• Mandatory for: Photo Spheres, GCP checks."]
    Exp -->|"No: Daylight, Shutter >= 1/1000s"| Accuracy{"Is High-Precision Sub-Centimeter<br>Spatial Calibration Required?"}
    Accuracy -->|"Yes: Tower Audit, Close Facades"| StopAndShoot
    Accuracy -->|"No: Large 2D/3D Ortho Area Survey"| Continuous["Continuous / Distance Interval (continuous)<br>• Drone flies smoothly along path without stopping.<br>• Saves 35-50% battery & flight time.<br>• Best for: 2D Grids, Corridors, Splats."]
```

### Gimbal Pitch Decision Tree
```mermaid
flowchart TD
    GimbalStart["Select Gimbal Pitch Angle"] --> TargetType{"What is the target surface orientation?"}
    TargetType -->|"Flat Ground / Nadir Ortho"| Nadir["-90° (Nadir)<br>Standard 2D orthomosaics, vegetation indices, DEMs"]
    TargetType -->|"3D Buildings / Gaussian Splats / Stockpiles"| Oblique["-60° to -45° (Oblique)<br>Captures both horizontal roofs and vertical wall facades"]
    TargetType -->|"Vertical Facade / Tower / Dam Face"| Horizontal["0° to -20° (Horizontal / Sub-Horizontal)<br>Direct perpendicular facade standoff imaging"]
    TargetType -->|"Road Following with Lateral Offset"| RoadFocus["Auto (Road-Focus Dynamic Tangent)<br>Automatically calculates atan2(altitude, offset)"]
    TargetType -->|"360° Spherical Panorama"| PanoTiers["Multi-Pitch Programmed Rings<br>Zenith (+30°), Horizon (0°), Lower (-30°), Nadir (-90°)"]
```

### Heading Mode Decision Tree
```mermaid
flowchart TD
    HeadingStart["Determine Drone Heading Mode"] --> Inspection{"What is the spatial focus of the camera?"}
    Inspection -->|"Direction of Flight Travel"| FollowWayline["Follow Wayline (followWayline)<br>• Aircraft nose points along forward tangent of travel.<br>• Best for: 2D Grids, Corridors, Road Following."]
    Inspection -->|"Central Point of Interest (POI)"| TowardCenter["Fixed / Toward Center (towardCenter)<br>• Aircraft nose locks onto center coordinate at all points.<br>• Best for: Orbits, Tower Audits, Star Pass, Helix."]
    Inspection -->|"Cinematic Dynamic Pan Between Waypoints"| SmoothTransition["Smooth Transition (smoothTransition)<br>• Interpolates yaw angles smoothly from point to point.<br>• Best for: Hyperlapse and custom cinematic paths."]
    Inspection -->|"Fixed Magnetic Compass Direction"| FixedAngle["Fixed Angle / Custom Manual<br>• Aircraft maintains constant absolute compass heading.<br>• Best for: Solar glare avoidance, windy crosswind drift."]
```

### Path & Turn Mode Decision Tree
```mermaid
flowchart TD
    PathStart["Select Turn / Path Mode"] --> Cap{"What capture mode is selected?"}
    Cap -->|"Stop & Shoot"| Straight["Straight / Point-to-Point (straight)<br>• Aircraft stops squarely on waypoint before taking photo.<br>• Corner Radius = 0m."]
    Cap -->|"Continuous / Distance Interval"| Speed{"Priority: Battery Speed vs Exact Footprint?"}
    Speed -->|"Battery Efficiency & Smoothness"| Curved["Curved / Coordinated Turn (curved)<br>• Aircraft banks smoothly through waypoint radius.<br>• Prevents abrupt braking, saves battery."]
    Speed -->|"Exact Perimeter Boundary Alignment"| StraightTurn["Straight with Turn Speed Boost<br>• Fly straight survey lines, overshoot perimeters."]
```

### Overlap & Altitude (GSD) Decision Tree
```mermaid
flowchart TD
    GsdStart["Determine Target Altitude & Overlap"] --> GsdGoal{"What Ground Sample Distance (GSD) is required?"}
    GsdGoal -->|"Sub-Centimeter Survey (< 1.5 cm/px)"| HighRes["Lower Altitude (25m - 50m AGL)<br>Front Overlap: 75% - 80%<br>Side Overlap: 70% - 75%"]
    GsdGoal -->|"Standard Cadastral / 3D Splat (1.5 - 3.0 cm/px)"| StdRes["Medium Altitude (50m - 80m AGL)<br>Front Overlap: 70% - 75%<br>Side Overlap: 65% - 70%"]
    GsdGoal -->|"Broad Recon / Large Acreage (> 3.0 cm/px)"| BroadRes["High Altitude (80m - 120m AGL)<br>Front Overlap: 65% - 70%<br>Side Overlap: 60%"]

    HighRes --> FeatureCheck{"Complex Canopy or Tall Vertical Walls?"}
    StdRes --> FeatureCheck
    BroadRes --> FeatureCheck

    FeatureCheck -->|"Yes: Tall Trees / Dense Architecture"| BoostOverlap["Boost Overlap to 80% / 80%<br>Prevents parallax stitching voids and blind spots"]
    FeatureCheck -->|"No: Open Field / Low Vegetation"| KeepOverlap["Standard Overlap is Optimal"]
```

---

## 4. Flight Pattern Settings Applicability Matrix

This matrix details exactly which parameters apply to each of Aalaapi Sky's **26 flight patterns**:

| Flight Pattern | Altitude / Height | Width / Radius | Length / Height | Rotation Angle | Front Overlap | Side Overlap | Standoff Dist | Gimbal Pitch | Heading Mode | Path / Turn Mode | Capture Mode | Speed | Turn Speed Boost | Specific Controls |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **2D Map (single)** | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ | -90° (Nadir) | Follow Wayline | Straight / Curved | Cont / Stop&Shoot | ✅ | ✅ | Turnaround Overshoot |
| **3D Splat (double)** | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ | -60° (Oblique) | Follow Wayline | Straight / Curved | Cont / Stop&Shoot | ✅ | ✅ | Turnaround Overshoot, Crosshatch passes |
| **Target Splat (target-splat)** | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ❌ | -45° to -60° | Follow / POI | Straight / Curved | Cont / Stop&Shoot | ✅ | ✅ | Smart line trimming, Framing modes |
| **Circular Orbit (orbit)** | ✅ | Radius | ❌ | ❌ | ✅ (Spacing) | ❌ | ❌ | -45° to -30° | Fixed (Toward Center) | Curved | Cont / Stop&Shoot | ✅ | ❌ | Orbit Radius, Photo Step Angle |
| **Multi-Tier Orbit (multi-orbit)** | Min/Max Alt | Radius | ❌ | ❌ | ✅ (Spacing) | ❌ | ❌ | -60° to -30° | Fixed (Toward Center) | Curved | Cont / Stop&Shoot | ✅ | ❌ | Orbit Tiers, Min/Max Alt, Descent order |
| **Tower Audit (tower)** | Min/Max Alt | Radius | ❌ | ❌ | ✅ | ✅ | ✅ | 0° to -30° | Fixed (Toward Center) | Straight / Curved | Cont / Stop&Shoot | ✅ | ❌ | Tower Tiers, Guy Wire Buffer, Horiz/Vert passes |
| **Vertical Facade (vertical-facade)** | Min/Max Alt | Facade Width | ❌ | ✅ | ✅ | ✅ | ✅ | 0° (Horizontal) | Fixed (Facing Wall) | Straight / Curved | Cont / Stop&Shoot | ✅ | ❌ | Facade Standoff, Raster Order, Min/Max Alt |
| **House Front & Overhangs (house-front-overhang)** | Roof / Eave / Low Alt | House Width | ❌ | ✅ | ✅ | ✅ | ✅ | -30° / 0° / +25° Up | Cross-Yaw ±25° + Corner Wrap | Straight | Stop&Shoot / Cont | ✅ | ❌ | 3-Pass Toggle (Roofline/Facade/Soffit), Upward Pitch (+5° to +60°), Extra Soffit Standoff, Garage Cross-Yaw (±10°–45°), Corner Wrap (15°–60°), Pass Order |
| **Continuous Helix (continuous-helix)** | Start/End Alt | Start/End Rad | ❌ | ❌ | ✅ | ❌ | ❌ | Auto / POI | Fixed (Toward Center) | Curved (Spiral) | Continuous (Locked) | ✅ | ❌ | Helix Loops, Direction (CW/CCW), Pitch Taper |
| **Star Pass (star-pass)** | ✅ | Radius | ❌ | ✅ | ✅ (Spacing) | ❌ | ❌ | -60° to -90° | Follow Wayline | Straight | Cont / Stop&Shoot | ✅ | ❌ | Spoke / Radial count (3-12), Diametric passes |
| **360° Photo Sphere (photo-sphere)** | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | Multi-Ring Auto | Procedural Multi-Yaw | Straight | Stop&Shoot (Locked) | ✅ | ❌ | Ring Tiers (+30°, 0°, -30°, -90°), Shots/Ring |
| **Hyperlapse (hyperlapse)** | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | Keyframe Start/End | Smooth Transition | Curved (Spline) | Continuous (Locked) | ✅ | ❌ | Interval seconds, Keyframe interpolation |
| **Light Art (light-art)** | ✅ | Radius / Time Limit | ❌ | ❌ | ❌ | ❌ | ❌ | Ground Locked | Follow Wayline | Curved (Spline) | Continuous | 1–5 m/s | ❌ | Sky Drawing Shape, Shutter Auto-Sizing, 3D Canvas Tilt (0-90°), Compass Dial, Ground Safety Deck, Auxiliary LED beacon |
| **Grid + Orbit Combo (grid-orbit-combo)** | ✅ | Radius | ❌ | ✅ | ✅ | ✅ | ✅ (Orbit Standoff) | -45° to -60° | Follow (Grid) + Center (Orbit) | Straight / Curved | Cont / Stop&Shoot | ✅ | ✅ | Top Grid Nadir + Single Outer Orbit Ring |
| **Grid + Multi-Orbit (grid-multi-orbit-combo)** | Min/Max Alt | Radius | ❌ | ✅ | ✅ | ✅ | ✅ (Orbit Standoff) | -45° to -60° | Follow (Grid) + Center (Orbit) | Straight / Curved | Cont / Stop&Shoot | ✅ | ✅ | Top Grid Nadir + Multi-Tier Facade Orbit Rings |
| **Road Following (road-following)** | ✅ | ❌ | ❌ | ❌ | ✅ (Spacing) | ❌ | ❌ | Auto (Road Focus) | Road Focus / Follow | Straight / Curved | Cont / Stop&Shoot | ✅ | ❌ | Road Offset (Left/Right), Road Snap |
| **Corridor Mapping (corridor)** | ✅ | Corridor Width | ❌ | ❌ | ✅ | ❌ | ❌ | -90° to -60° | Follow Wayline | Straight / Curved | Cont / Stop&Shoot | ✅ | ✅ | Swath Width, Number of Passes, Overshoot |
| **Freeform Flight Plan (freeform)** | ✅ (Per WP) | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | Manual / WP Override | Manual / Follow | Straight / Curved | Cont / Stop&Shoot | ✅ | ❌ | Manual click nodes, Per-waypoint overrides |
| **Exclusion Zone: Box (exclusion-box)** | Floor / Ceiling | Box Width | Box Height | ✅ | ❌ | ❌ | ❌ | N/A | N/A | N/A | N/A | N/A | ❌ | Keep-Out Volume, Floor/Ceiling AGL limits |
| **Exclusion Zone: Freeform (exclusion-freeform)** | Floor / Ceiling | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | N/A | N/A | N/A | N/A | N/A | ❌ | Arbitrary Polygon Boundary, 3D Airspace Buffer |
| **Boundary / Parcel (boundary-polygon)** | Elevation Offset | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | N/A | N/A | N/A | N/A | N/A | ❌ | Stroke Color, Fill Opacity, Acreage/Perimeter |
| **Fiducial / GCPs (fiducial-markers)** | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | N/A | N/A | N/A | N/A | N/A | ❌ | ArUco / AprilTag Dictionary, Physical Size, Role |
| **Hemispherical Dome (dome-shell)** | Base Alt + R | Standoff ($R$) | ❌ | ❌ | ✅ (Spacing) | ❌ | $R$ | Auto-Radial ($-\theta$ to -90°) | Fixed (Toward Center) | Curved (Dome) | Cont / Stop&Shoot | ✅ | ❌ | Elevation Tiers (2-8), Zenith Nadir Cap, Descent Order |
| **Polygon Area Grid (polygon-grid)** | ✅ | Clipped Poly | Clipped Poly | ✅ / Auto | ✅ | ✅ | ❌ | -90° / -60° | Follow Wayline | Straight / Curved | Cont / Stop&Shoot | ✅ | ✅ | Single/Double pass, Auto sweep angle optimization, Sync from Boundary |
| **Search & Rescue (sar-search)** | ✅ | Track Spacing | Radius | Bearing | ✅ (Spacing) | ❌ | ❌ | -45° to -90° | Follow Wayline | Straight (90°/120°) | Cont / Stop&Shoot | ✅ | ❌ | Expanding Square (ESS) vs Sector (Victor Sierra), Track Spacing, Max Legs |
| **Perimeter Patrol (perimeter-patrol)** | ✅ | Offset ($m$) | ❌ | ❌ | ✅ (Spacing) | ❌ | Offset | -60° to 0° | Inward / Outward / Tangent | Curved Loop | Cont / Stop&Shoot | ✅ | ❌ | Standoff Offset (-50 to +50m), Heading Lock, CW/CCW Direction, Laps |
| **Cinematic Reveal (cinematic-reveal)** | Start/End Alt | Start/End Dist | ❌ | Azimuth | Frame Interval | ❌ | Standoff | Dynamic POI Pitch | Fixed (Toward Center) | Curved (Spline) | Continuous (Locked) | 1–5 m/s | ❌ | Dronie / Rocket / Boomerang, POI Elevation Offset, Eccentricity |

---

## 5. Pattern Deep Dives & Operational Recommendations

### 2D Map (`single`) & 3D Splat (`double`)
- **Primary Use**: Topographic mapping, multispectral agriculture, boundary elevation models (`single`); 3D mesh reconstruction, Gaussian splatting, volumetric stockpile calculations (`double`).
- **Gimbal Pitch**: `-90°` for 2D nadir orthomosaics. For 3D Gaussian Splats, set pitch to `-60°` or `-45°` so that building eaves, vertical walls, and vegetation understory are fully illuminated.
- **Turnaround Overshoot**: Set between 10m and 20m. This forces the drone to execute its 180° turnaround outside the survey area, ensuring that every photo taken within the survey zone has reached constant linear velocity and stable gimbal leveling.

### Target Splat (`target-splat`)
- **Primary Use**: High-efficiency 3D reconstruction of a specific building, compound, or site footprint.
- **Smart Line Trimming**: Automatically trims unneeded survey passes that do not project onto the target centroid, saving 30% to 50% in flight time and battery consumption compared to standard grids.
- **Framing Modes**:
  - `balanced`: Recommended default. Auto-trims distant lead-up photos where the target is merely a speck on the horizon.
  - `tight`: Maximum battery savings. Focuses only on high-density target imagery.
  - `full`: Legacy sensor frustum coverage.

### Circular Orbit (`orbit`) & Multi-Tier Orbit (`multi-orbit`)
- **Primary Use**: Monuments, isolated structures, circular tanks, architectural focal points.
- **Heading Mode**: Automatically locked to `towardCenter`. As the drone orbits along the circumference, its nose and camera continually face inward.
- **Multi-Orbit Descent Order**: Standard practice is `max-to-min` (descending rings) to prevent propeller downwash on dust and loose debris below the aircraft during early flight stages.

### Tower Audit (`tower`)
- **Primary Use**: Cellular towers, radio masts, wind turbine hubs, guyed transmission pylons.
- **Guy Wire Buffer**: Crucial failsafe setting (typically 5m to 15m) that expands the standoff clearance to keep the aircraft safely away from angled guy cables.
- **Movement Direction**: Choose `horizontal` rings for level-by-level inspection, or `vertical` columns for climbing facade audits.

### Vertical Facade (`vertical-facade`)
- **Primary Use**: High-rise building facades, dams, retaining walls, quarry cliff faces, bridge piers.
- **Gimbal Pitch**: Set to `0°` (horizontal) or `-10°` (slight downward dip).
- **Standoff Distance**: Typically 5m to 20m depending on lens focal length and target GSD. Ensure obstacle sensing system is active and calibrated.

### Continuous Helix (`continuous-helix`)
- **Primary Use**: Smooth corkscrew ascending or descending flyover around statues, towers, or spiraling architecture.
- **Path Mode**: Automatically locked to `curved` for continuous coordinated helical motion.
- **Capture Mode**: Continuous distance interval capture ensures seamless 3D point cloud generation without stopping jerk.

### Star Pass (`star-pass`)
- **Primary Use**: Forensic inspection, incident assessment, and POI cross-hatching.
- **Spokes / Radials**: Configurable between 3 and 12 diametric passes intersecting directly over the target center. Provides multi-aspect illumination from all compass azimuths.

### Corridor Mapping (`corridor`) & Road Following (`road-following`)
- **Primary Use**: Linear infrastructure: highways, pipelines, utility lines, railways, trails.
- **Corridor Mapping**: Uses multi-swath parallel passes across a polyline corridor width, with customizable turnaround overshoot beyond both ends.
- **Road Following**: Follows a single centerline with adjustable lateral offset (`-15m` to `+15m`). The camera uses `auto` road-focus mode, dynamically adjusting pitch to keep the road surface centered in frame.

### Hemispherical Dome / Geodesic Shell (`dome-shell`) (Issue #159)
- **Primary Use**: 3D Gaussian Splatting (3DGS), NeRF, domes, monuments, statues, and tree canopy reconstruction.
- **Constant Radial Standoff**: Spaced along a 3D hemisphere ($r = R\cos\theta$, $z = z_0 + R\sin\theta$) keeping the camera at constant Euclidean distance $R$ from the subject across all elevation angles.
- **Automatic Radial Pitch**: Gimbal pitch is continuously computed as $-\theta$ (e.g., -20° up to -80°), topped by an optional Nadir Zenith Cap (-90°).
- **Descent Order**: Choose `max-to-min` (descending rings) to prevent propeller rotor wash from disturbing ground dust during early survey phases.

### Custom Polygon Area Grid (`polygon-grid`) (Issue #160)
- **Primary Use**: Agricultural fields, irregular cadastral parcels, solar farm sections, and golf courses.
- **Ray-Polygon Clipping**: Automatically clips lawn-mower survey lines to the exact interior of an arbitrary polygon, eliminating battery drain on exterior turnaround overshoots.
- **Auto-Align Sweep Angle**: Analyzes the polygon's convex hull and edge orientations to select the sweep angle that minimizes turnaround count (saving 15–35% in flight duration).
- **Boundary Sync**: One-click sync from any active `boundary-polygon` parcel layer.

### Search & Rescue (`sar-search`) (Issue #161)
- **Primary Use**: Wilderness search and rescue, thermal missing-person searches, and maritime datum sweeps following IAMSAR standards.
- **Expanding Square Search (ESS)**: Starts directly at the Last Known Position (LKP) datum `(0, 0)` and spirals outward in orthogonal 90° legs ($d, d, 2d, 2d, 3d, 3d\dots$).
- **Sector Search (Victor Sierra)**: Flies 3 equilateral triangular sectors of radius $R$ through the LKP datum from 6 distinct compass directions to detect subjects partially occluded by terrain, trees, or sun glare.

### Perimeter / Fenceline Patrol (`perimeter-patrol`) (Issue #162)
- **Primary Use**: Facility security audits, levee inspections, property line encroachment checks, and firebreak verification.
- **Standoff Offset**: Traces a closed polygon boundary at a configurable inward or outward offset (e.g. -10m inside fenceline to +25m standoff).
- **Directional Camera Lock**: Locks aircraft yaw `inward` (+90° normal toward compound interior), `outward` (-90° normal toward exterior buffer), or `tangent` (forward along fence line).

### Cinematic Reveal & Boomerang (`cinematic-reveal`) (Issue #163)
- **Primary Use**: Automated cinematic media production, real estate reveals, and landscape videography.
- **Dronie (Pull-Back Climb)**: Smooth linear recession and altitude climb along a compass azimuth with dynamic trigonometric POI gimbal tracking ($-\arctan2(z - z_{\text{POI}}, d)$).
- **Rocket**: Vertical crane ascent with gradual pitch tilt from horizon (-15°) down to nadir (-90°).
- **Boomerang (Elliptical Orbit)**: Eccentric oval orbit with dynamic altitude wave (ascending on far end, descending on near end) keeping camera locked on the central focal point.

---

## 6. Best Practice Value Ranges by Mission Type

| Mission Type | Recommended Pattern | Altitude (AGL) | Speed | Front Overlap | Side Overlap | Gimbal Pitch | Capture Mode | Heading Mode |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **2D Topographic Ortho** | 2D Map (`single`) | 60–90m | 7–10 m/s | 75% | 70% | -90° (Nadir) | Continuous | Follow Wayline |
| **3D Gaussian Splat** | 3D Splat (`double`) | 45–65m | 5–7 m/s | 75% | 75% | -60° | Continuous | Follow Wayline |
| **Target Building Mesh** | Target Splat (`target-splat`) | 35–55m | 4–6 m/s | 80% | 75% | -45° | Continuous | Toward Center / Follow |
| **Cell Tower Audit** | Tower (`tower`) | 15–70m | 2–4 m/s | 80% | 75% | 0° to -20° | Stop & Shoot | Toward Center |
| **Dam / Wall Inspection** | Vertical Facade (`vertical-facade`) | 10–50m | 2–4 m/s | 80% | 75% | 0° | Stop & Shoot | Fixed (Toward Wall) |
| **Linear Road / Pipeline** | Corridor (`corridor`) | 50–80m | 6–8 m/s | 75% | 70% | -70° | Continuous | Follow Wayline |
| **360° Virtual Tour** | Photo Sphere (`photo-sphere`) | 30–60m | 3 m/s | N/A | N/A | Multi-Ring | Stop & Shoot | Procedural Multi-Yaw |
| **Time-Lapse Transit** | Hyperlapse (`hyperlapse`) | 20–50m | 1–3 m/s | N/A | N/A | Keyframed | Continuous | Smooth Transition |
| **Night Sky Painting** | Light Art (`light-art`) | 30–80m | 2–4 m/s | N/A | N/A | Ground Locked | Continuous | Follow Wayline |

---

*Document Version: 1.182.0 — Maintained by Aalaapi Sky Mission Systems*


---

## 4. Terrain Following & Digital Elevation Model (DEM) Engine

When surveying undulating topography, valleys, open-pit quarries, or hilly terrain, traditional flat-plane photogrammetry missions produce non-uniform Ground Sampling Distance (GSD) and risk Controlled Flight Into Terrain (CFIT). Aalaapi Sky includes an automated **Terrain Following & DEM Engine** (Issue #129):

1. **Elevation Data Sources (High-Resolution DEMs)**:
   - **Drone Recon DSM/DTM (Sub-Decimeter 2cm–10cm)**: Native support for centimeter-accurate photogrammetry exports (WebODM, Pix4D, Agisoft Metashape, RealityCapture) in `.tif` or `.asc` format with automatic geodetic forward projection for UTM North/South zones (`EPSG:326xx`/`327xx`), NAD83, ETRS89, and Web Mercator (`EPSG:3857`).
   - **USGS 3DEP LiDAR (1m–3m USA)**: Live batch elevation sampling via the official USGS 3DEP Elevation ImageServer (`getSamples` multipoint queries) and EPQS v1 REST API with automatic global Copernicus DEM fallback.
   - **EU & National LiDAR (0.5m–5m Europe)**: Live regional European elevation queries (IGN France RGE ALTI 1m API for France/Territories, Swisstopo 0.5m/2m, and EU-DEM 25m) and Esri ASCII Grid (`.asc`) parsing.
   - **Open-Meteo Global Copernicus DEM**: Worldwide baseline 30m resolution elevation sampling.
   - **Companion Bridge Caching Proxy**: Local offline tile and elevation response cache (`/api/elevation`).
2. **Dynamic Waypoint Modulation**:
   - Computes target altitude $Z_i = E(x_i, y_i) + \text{Target AGL}$.
   - Applies automated two-pass slope gradient smoothing (maximum climb/descent slope angle $\le 20^\circ$) to eliminate abrupt vertical stair-stepping.
3. **Visualization & Profiling**:
   - **2D Elevation Cross-Section Profile**: Collapsible bottom drawer beneath 2D Leaflet canvas.
   - **3D Terrain Relief**: Displaces Three.js ground mesh vertices to visualize contoured ground topography and undulating flight lines.
4. **Three-Tier Cascade**:
   - Tier 1: Global Terrain Following toggle and default Target AGL in Section 3.
   - Tier 2: Layer Terrain Following override, Target AGL, Max Slope Limit ($10^\circ$ to $35^\circ$), and DEM source selector in Section 2.
   - Tier 3: Waypoint overrides displaying surface elevation with manual altitude lock.

---

## 7. Photography & Post-Processing Tool Mapping (WebODM, 3D Gaussian Splatting, Photogrammetry & Media)

Selecting the right flight pattern depends directly on the **downstream reconstruction or post-processing software** you plan to use. Different engines (Structure-from-Motion orthomosaic stitchers vs. 3D Gaussian Splatting vs. Dense MVS vs. 360° spherical stitchers) have strict requirements on camera parallax, gimbal pitch, and shutter blur.

### Software-to-Flight-Plan Decision Tree

```mermaid
flowchart TD
    ToolStart["What is your target open-source tool or workflow?"] --> GIS["WebODM / OpenDroneMap / QGIS (2D/3D GIS)"]
    ToolStart --> Splat["gsplat / Brush / SuperSplat / Nerfstudio / COLMAP (3DGS / NeRF)"]
    ToolStart --> MVS["Meshroom / OpenMVG / OpenMVS / CloudCompare (Dense MVS)"]
    ToolStart --> Media["Hugin / Pannellum / FFmpeg / Kdenlive / Darktable / GIMP"]
    ToolStart --> SAR["Thermal Imagery / IAMSAR / ATAK / OpenCV ArUco GCPs"]

    GIS -->|"2D Ortho, DSM/DTM, NDVI"| WebOdmOrtho["webodm-ortho: 2D Map (single) or polygon-grid<br>-90° Nadir | 75%/70% Overlap | Continuous"]
    GIS -->|"3D Site Mesh & Stockpiles"| WebOdm3D["webodm-3d: 3D Splat (double) or grid-orbit-combo<br>-60° Oblique | 75%/75% Overlap | Continuous"]
    GIS -->|"Linear Highway / Pipeline"| CorridorGIS["corridor-gis: Corridor (2-3 passes) or road-following<br>-75° Pitch | 75%/70% Overlap"]

    Splat -->|"Isolated Object / Statue / Tree"| SplatObj["splat-object: Hemispherical Dome (dome-shell)<br>Auto-Radial -20° to -90° | 80%/75% | Curved"]
    Splat -->|"Compound / Campus Scene"| SplatScene["splat-scene: Target Splat (target-splat) + low orbit<br>-50° Pitch | 80%/75% | transforms.json"]

    MVS -->|"Architecture / Heritage BIM"| RCStruct["rc-structure: Grid + Multi-Tier Orbit (grid-multi-orbit-combo)<br>-55° Combo | 80%/80% | Stop & Shoot"]
    MVS -->|"Wall / Dam / Crack Audit"| FacadeWall["facade-wall: Vertical Facade (vertical-facade)<br>0° Horizontal | 80%/75% | Stop & Shoot"]
    MVS -->|"Cell Tower / Wind Turbine"| TowerAudit["tower-audit: Tower Audit (tower)<br>-15° Pitch | 80%/75% | Stop & Shoot"]

    Media -->|"360° x 180° Virtual Tour"| Pano360["pano-360: Photo Sphere (photo-sphere)<br>Multi-Ring Auto | Stop & Shoot | GPano XMP"]
    Media -->|"Motion Time-Lapse"| HyperlapseVid["hyperlapse-video: Hyperlapse (hyperlapse)<br>-25° Spline | Smooth Transition"]
    Media -->|"Dronie / Rocket / Boomerang"| CinMedia["cinematic-media: Cinematic Reveal (cinematic-reveal)<br>Dynamic POI | Video Continuous"]
    Media -->|"Night LED Sky Vector Art"| LightPaint["light-painting: Light Art (light-art)<br>-90° Ground Locked | Continuous"]

    SAR -->|"Sub-cm Survey Control"| GCPSurvey["gcp-survey: fiducial-markers + single + star-pass<br>-90° / -65° | 80%/75% | Stop & Shoot"]
    SAR -->|"Thermal SAR / Perimeter"| ThermalSAR["thermal-sar: sar-search or perimeter-patrol<br>-50° Oblique | 70%/65% | Continuous"]
```

### 14-Profile Tool-to-Pattern Compatibility Matrix

| Preset ID | Target Open-Source Tool / Workflow Type | Deliverable Type | Primary Pattern(s) | Multi-Layer / Combo Recommendation | Gimbal Pitch | Overlap (F / S) | Capture / Turn Mode |
| :--- | :--- | :--- | :--- | :--- | :---: | :---: | :--- |
| `webodm-ortho` | **WebODM / OpenDroneMap, QGIS (2D Ortho GIS)** | 2D Orthomosaic, GeoTIFF DSM/DTM, NDVI | `single` or `polygon-grid` | Add `fiducial-markers` (AprilTag/ArUco GCPs) | `-90°` | `75% / 70%` | `continuous` / `straight` |
| `webodm-3d` | **WebODM 3D Model, OpenMVS, Meshroom** | Textured 3D Site Mesh & Stockpiles | `double` | `single` (`-90°`) + `double` (`-60°`) or `grid-orbit-combo` | `-60°` | `75% / 75%` | `continuous` / `curved` |
| `splat-object` | **gsplat, Brush, SuperSplat (3DGS Object Tools)** | Object-Centric 3D Gaussian Splat / NeRF | `dome-shell` | `dome-shell` (3–5 rings + Zenith Cap) or `multi-orbit` | `-45°` / Auto | `80% / 75%` | `continuous` / `curved` |
| `splat-scene` | **Nerfstudio (`splatfacto`), COLMAP / GLOMAP** | Compound / Campus Scale 3DGS | `target-splat` | `target-splat` (`balanced`, `-50°`) + low `orbit` (`-25°`) | `-50°` | `80% / 75%` | `continuous` / `curved` |
| `rc-structure` | **Meshroom (AliceVision), OpenMVG / OpenMVS** | High-Poly Architecture & Heritage BIM Mesh | `grid-multi-orbit-combo` | Top Nadir Grid + 3-Tier Descending Orbits | `-55°` | `80% / 80%` | `stopAndShoot` / `curved` |
| `facade-wall` | **CloudCompare, OpenMVS, MeshLab (Facade Tools)** | Vertical Orthophoto, Crack Audit & M3C2 Diff | `vertical-facade` | Pair with `fiducial-markers` on wall face | `0°` | `80% / 75%` | `stopAndShoot` / `straight` |
| `holiday-lights-eaves` | **Holiday Light Quoting, WebODM, Brush / gsplat** | House Front, Gables & Under-Overhang Soffits | `house-front-overhang` | 3-Pass (`-30°`, `0°`, `+25°`) + `±25°` Cross-Yaw + `35°` Corner Wrap | `-30° / 0° / +25°` | `80% / 75%` | `stopAndShoot` / `straight` |
| `tower-audit` | **OpenDroneMap, CloudCompare (Tower Audit)** | Lattice Cell Tower, Turbine & Pylon Audit | `tower` | Add `exclusion-box` over guy-wire anchors | `-15°` | `80% / 75%` | `stopAndShoot` / `straight` |
| `corridor-gis` | **WebODM / OpenDroneMap, QGIS (Corridor GIS)** | Highway, Pipeline, Rail & Utility Corridor | `corridor` | 2–3 parallel passes (`-75°`) or `road-following` | `-75°` | `75% / 70%` | `continuous` / `straight` |
| `pano-360` | **Hugin, Pannellum, Marzipano (360° Pano Tools)** | $360^\circ \times 180^\circ$ Virtual Tour Sphere | `photo-sphere` | Stack multiple `photo-sphere` nodes | Multi-Ring | Pano Rings | `stopAndShoot` / `straight` |
| `hyperlapse-video` | **FFmpeg, Darktable, Kdenlive (Time-Lapse Tools)** | Smooth Motion Time-Lapse & Hyperlapse | `hyperlapse` | `Spline` (native) or `Dense` (RAW frames) | `-25°` Spline | Interval | `continuous` / `curved` |
| `cinematic-media` | **Kdenlive, Blender VSE, Shotcut, FFmpeg** | 4K/60fps Dronie, Rocket & Boomerang Reels | `cinematic-reveal` | Combine Dronie, Rocket & Boomerang layers | Dynamic POI | Video | `video` / `curved` |
| `light-painting` | **Darktable, GIMP, ImageMagick (Light Stack)** | Nighttime Drone LED Sky Vector Art | `light-art` | Pair with ground tripod camera (8s–30s Bulb) | `-90°` | LED Spline | `continuous` / `curved` |
| `gcp-survey` | **OpenCV ArUco/AprilTag, WebODM GCP** | Sub-Centimeter Ground Control & Scale Bars | `fiducial-markers` | 5–9 GCPs + `single` (`-90°`) + `star-pass` (`-65°`) | `-90°` / `-65°` | `80% / 75%` | `stopAndShoot` / `straight` |
| `thermal-sar` | **Thermal Imagery, IAMSAR, ATAK (Open CoT)** | Wilderness SAR, Thermal & Perimeter Patrol | `sar-search` | `sar-search` (ESS / Sector) or `perimeter-patrol` | `-50°` | `70% / 65%` | `continuous` / `straight` |

### Deep-Dive Recipes by Toolchain
1. **WebODM / OpenDroneMap & QGIS**:
   - For flat 2D orthomosaics, use `single` or `polygon-grid` at `-90°` with `--dsm`, `--dtm`, and `--orthophoto-resolution 2`. Add a cross-diagonal `star-pass` (`-65°`) or `double` (`-60°`) when surveying non-RTK sites to eliminate the radial "bowling effect" in SfM bundle adjustment.
   - For hilly terrain, always enable **Terrain Following** to maintain uniform GSD across valleys and ridges.
2. **3D Gaussian Splatting (gsplat, Brush, SuperSplat, Nerfstudio `splatfacto`)**:
   - **Never fly pure `-90°` nadir-only grids** for Gaussian Splatting; 3DGS requires multi-angle view-dependent parallax (`dome-shell` for objects, `target-splat` + low `orbit` for compounds) to prevent sky "floater" artifacts and smeared building facades.
   - Keep gimbal pitch $\le -15^\circ$ on perimeter passes so the sky horizon is excluded from training frames.
   - Use the Node-RED `aalaapi-splat-prep` node to export camera extrinsics directly into `transforms.json` for Nerfstudio.
3. **Dense MVS Photogrammetry (Meshroom / AliceVision, OpenMVG, OpenMVS, CloudCompare)**:
   - Dense MVS pipelines require gradual angular transitions ($< 15^\circ$ between adjacent rings) to connect roof nadir imagery to vertical facades without splitting into disconnected components; `grid-multi-orbit-combo` automates this transition.
   - For hairline crack inspection (`vertical-facade`, `tower`), always select `stopAndShoot` to eliminate rolling shutter skew.
4. **360° Panoramas, Hyperlapse & Night Light Art (Hugin, Pannellum, FFmpeg, Darktable, Kdenlive, GIMP)**:
   - `photo-sphere` exports Google `GPano` XMP metadata sidecars automatically for instant interactive playback in Pannellum and Marzipano.
   - `hyperlapse` interpolates smooth Catmull-Rom yaw and pitch curves to minimize jitter before optical-flow stabilization in FFmpeg or Kdenlive.

---

## Editing Geometry Directly on the 2D Map (Transform Handles)

Active flight layers automatically display interactive resize and rotate handles on the 2D map (toggle with the **`⤡`** map button or **`R`** key). Dragging drives the same underlying sliders and parameters as Section 2, with single-step undo (`Ctrl+Z`), **`Shift`** for 15° rotation snap, and **`Alt`** to anchor the opposite edge during rectangular or polygon resizes.

| Pattern | Resize Handle(s) → Parameter | Rotate Knob → Parameter |
|---|---|---|
| `single`, `double`, `target-splat`, `exclusion-box` | 4 edges + 4 corners → `grid-width` / `grid-height` | `grid-rotation` (CCW) |
| `orbit`, `multi-orbit` | Radius handle → `grid-width` | — |
| `grid-orbit-combo`, `grid-multi-orbit-combo` | Radius handle → `grid-width` | `grid-rotation` (CCW) |
| `tower` | Radius handle → `tower-radius` | — |
| `continuous-helix` | 2 radius handles → `helix-radius-start`, `helix-radius-end` | — |
| `dome-shell` | Radius handle → `dome-radius` | — |
| `star-pass` | Radius handle → `star-pass-radius` | `grid-rotation` (CCW) |
| `sar-search` | Expanding: corner → `sar-track-spacing` / Sector: radius → `sarRadius` | `sar-bearing` (compass CW) |
| `vertical-facade`, `house-front-overhang` | 2 end handles → `facade-width` / `house-width` | `grid-rotation` (CCW) |
| `polygon-grid`, `perimeter-patrol` | 4 edges + 4 corners → scales flight layer's own vertices | Rotates flight layer's own vertices |
| `cinematic-reveal` | End handle → `cinematic-end-dist` | `cinematic-azimuth` (compass CW) |

*Vertex-based patterns (`freeform`, `corridor`, `road-following`, `hyperlapse`, `light-art`, `boundary-polygon`, `fiducial-markers`, `exclusion-freeform`) and `photo-sphere` do not show transform handles; drag individual waypoints or nodes directly.*

---

## Adjusting Altitude & Speed Directly on the 2D Map (Pattern-Anchored Grab Bars)

Active flight layers also display slim, transparent **Height & Speed Grab Bars** anchored directly beside the flight pattern on the 2D map (toggle with the **`↕`** map button below `⤡` or the **`H`** hotkey). Drag the cyan **Height** handle (elevation icon) or amber **Speed** handle (runner icon) vertically — hold **`Shift`** for fine-step precision, or click any readout pill to type an exact value. Every drag drives the same underlying Section 2 sidebar inputs with full Metric/Imperial conversion, mission-ceiling tick highlights, and single-step undo (`Ctrl+Z`).

- **Standard flight patterns** (`single`, `double`, `orbit`, `multi-orbit`, combos, `target-splat`, `corridor`, `polygon-grid`, `perimeter-patrol`, `sar-search`, `star-pass`, `freeform`, `hyperlapse`, `light-art`): cyan **Height** rail (`#altitude`) + amber **Speed** rail (`#speed`).
- **Dual-altitude patterns**: places both **Min / Max** (or **Start / End**) grab handles on the same vertical Height rail connected by a cyan altitude band (`tower`, `vertical-facade`, `continuous-helix`, `cinematic-reveal`, `house-front-overhang`, `exclusion-box`, `exclusion-freeform`), alongside the amber **Speed** rail (omitted for non-flight exclusion volumes).
- **Reference layers & edit modes** (`boundary-polygon`, `fiducial-markers`, polygon/corridor/boundary editing): automatically hides the grab bars and dims the `↕` toggle.
